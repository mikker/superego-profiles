#!/usr/bin/env python3
# git and gh on this VM, asking the user's computer for GitHub access as each is run: `superego ask-home` there answers
# with a token for one repository, good for an hour at most, or says why not. It's handed to that git or gh, and never
# written down. gh has it in its environment, and so has all that gh runs: git and its hooks, an editor, a pager, an
# extension. An alias that's a shell command of its own is refused it. git runs this as its credential helper for
# https://github.com (`github git get`); ~/.local/bin/gh is `github gh …`, which runs the real gh.
#
# `on <checkout> <repository>…` sets that up, and `off` takes away all that `on` ever set, as written in github.json:
# this user's git asks here for github.com; and in the checkouts of those repositories, a plain `git push` of a new branch
# makes its upstream, and an ssh address goes over HTTPS, where there's no ssh of theirs to use.
#
# What a project's setup or the VM's environment brought wins: another credential helper (then this one gives nothing,
# as git would have that helper keep it), a token in the environment, a gh that's signed in.
import glob, json, os, re, shlex, subprocess, sys
from urllib.parse import urlsplit

HOME = os.path.expanduser('~')
STATE = os.path.join(HOME, '.superego-cloud')
WAIT = 30
OURS = 'superego-cloud/github'
SET = os.path.join(STATE, 'github.json')
STAND_IN = os.path.join(HOME, '.local', 'bin', 'gh')


class Refused(Exception):
    pass


def path():
    return os.pathsep.join([os.environ.get('PATH', ''), os.path.join(HOME, '.local', 'bin'), '/usr/local/bin', '/usr/bin', '/bin'])


def home(repository):
    """What the user's computer answers for a repository (none: the only one this VM has)."""
    if not os.path.exists(os.path.join(STATE, 'ask-home')):
        raise Refused("GitHub access needs a newer Superego on this VM: update it on the Cloud machines page, on your computer.")
    question = {'repository': repository} if repository else {}
    try:
        ran = subprocess.run(['superego', 'ask-home', 'cloud-machines.github', '-'], input=json.dumps(question).encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=WAIT, env={**os.environ, 'PATH': path()})
    except subprocess.TimeoutExpired:
        raise Refused("your computer didn't answer: it may be asleep or offline. Try again once it's back.")
    except OSError:
        raise Refused("Superego isn't there to ask your computer with.")
    if ran.returncode != 0:
        said = ran.stderr.decode('utf-8', 'replace')
        said = said[said.index('superego: ') + len('superego: '):] if 'superego: ' in said else 'your computer couldn\'t be asked.'
        raise Refused(' '.join(said.split()))
    try:
        answer = json.loads(ran.stdout)
        answer['token']
        return answer
    except (ValueError, KeyError, TypeError):
        raise Refused("your computer's answer couldn't be read.")


def git(*args, input=None, env={}):
    return subprocess.run(['git', *args], input=input, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=WAIT, env={**os.environ, **env})


def others():
    """The credential helpers git has for github.com besides this one, in order: an empty one drops those before it."""
    found = []
    for record in git('config', '-z', '--get-regexp', r'^credential\.(.*\.)?helper$').stdout.decode('utf-8', 'surrogateescape').split('\0'):
        key, _, value = record.partition('\n')
        if not key:
            continue
        where = key[len('credential.'):-len('helper')].rstrip('.')
        if where:
            url = urlsplit(where)
            if url.scheme != 'https' or url.hostname != 'github.com':
                continue
        if value == '':
            found = []
        elif OURS not in value:
            found.append(value)
    return found


def credential(op):
    if op != 'get':
        return
    given = dict(line.split('=', 1) for line in sys.stdin.read().splitlines() if '=' in line)
    if given.get('protocol') != 'https' or given.get('host') != 'github.com':
        return
    theirs = others()
    if theirs:
        # Asked as if this one weren't here. Never given a token of ours, which git would have it write down.
        asked = ''.join(f'{key}={value}\n' for key, value in given.items() if key in ('protocol', 'host', 'username'))
        options = ['-c', 'credential.helper=', '-c', 'credential.useHttpPath=false', '-c', 'credential.https://github.com.useHttpPath=false']
        for helper in theirs:
            options += ['-c', f'credential.helper={helper}']
        got = git(*options, 'credential', 'fill', input=(asked + '\n').encode(), env={'GIT_TERMINAL_PROMPT': '0', 'GIT_ASKPASS': '/bin/false', 'SSH_ASKPASS': '/bin/false'})
        answer = dict(line.split('=', 1) for line in got.stdout.decode('utf-8', 'surrogateescape').splitlines() if '=' in line)
        if got.returncode == 0 and answer.get('password'):
            print(f"username={answer.get('username', '')}\npassword={answer['password']}")
            return
        raise Refused("git has another credential helper here, which has no sign-in for github.com, so it's not given Superego's: remove it from git's settings, or sign in with it.")
    parts = given.get('path', '').split('/')
    if len(parts) < 2 or not parts[0] or not parts[1]:
        raise Refused("git didn't say which repository it's for.")
    answer = home(f"{parts[0]}/{re.sub(r'[.]git$', '', parts[1])}")
    print(f"username=x-access-token\npassword={answer['token']}")
    if isinstance(answer.get('expires'), int):
        print(f"password_expiry_utc={answer['expires']}")


def real_gh():
    """The gh there is besides this one's stand-in."""
    for folder in path().split(os.pathsep):
        at = os.path.join(folder, 'gh')
        if not folder or not os.access(at, os.X_OK) or os.path.isdir(at):
            continue
        with open(at, 'rb') as f:
            if OURS.encode() in f.read(4096):
                continue
        return at
    return None


# As the user's computer knows them too (github-app.ts's repositoryOf): the ways git has to say a repository on github.com.
SSH = re.compile(r'^(?:(?:ssh://)?[^/@:]+@github\.com[:/](?:22/)?|ssh://[^/@]+@ssh\.github\.com:443/)([\w.-]+/[\w.-]+?)(\.git)?/?$', re.I)
HTTPS = re.compile(r'^https?://(?:[^/@]*@)?(?:www\.)?github\.com(?::443)?/([\w.-]+/[\w.-]+?)(\.git)?/?$', re.I)
SSH_HOSTS = ['git@github.com:', 'ssh://git@github.com/', 'ssh://git@github.com:22/', 'ssh://git@ssh.github.com:443/']


def repository_of(address):
    m = SSH.match(address) or HTTPS.match(address)
    return m.group(1) if m else None


def named(args):
    """The repository a gh command is for: said to it, else the checkout's it's run in. False: one that isn't on github.com."""
    said = None
    for i, arg in enumerate(args):
        if arg in ('-R', '--repo') and i + 1 < len(args):
            said = args[i + 1]
        elif arg.startswith('--repo='):
            said = arg[len('--repo='):]
        elif arg.startswith('-R') and len(arg) > 2:
            said = arg[2:].lstrip('=')
        elif arg == '--':
            break
    said = said or os.environ.get('GH_REPO')
    if said:
        return repository_of(said) or (m.group(1) if (m := re.match(r'^(?:github\.com/)?([\w.-]+/[\w.-]+)$', said, re.I)) else False)
    # A folder's or another host's says nothing: home knows it when there's only one.
    return repository_of(git('config', '--get', 'remote.origin.url').stdout.decode('utf-8', 'replace').strip())


# gh's own commands, which no alias takes the place of.
COMMANDS = {'agent-task', 'api', 'attestation', 'auth', 'browse', 'cache', 'codespace', 'extension', 'gist', 'gpg-key', 'issue', 'label', 'licenses', 'org', 'pr', 'preview', 'project', 'release', 'repo', 'ruleset', 'run', 'search', 'secret', 'skill', 'ssh-key', 'status', 'variable', 'workflow'}


def shell_alias(real, word):
    """Whether a word is an alias for a shell command of its own (`gh alias set --shell`), which would be run with the token."""
    if word in COMMANDS:
        return False
    listed = subprocess.run([real, 'alias', 'list'], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=WAIT).stdout.decode('utf-8', 'replace')
    return any(line.startswith(f'{word}:') and line[len(word) + 1:].strip().strip('\'"').startswith('!') for line in listed.splitlines())


def gh(args):
    real = real_gh()
    if not real:
        raise Refused("gh isn't installed on this VM.")
    run = lambda env: os.execve(real, [real, *args], env)
    env = dict(os.environ)
    words = [arg for arg in args if not arg.startswith('-')]
    # What needs no sign-in, and signing in itself, which is theirs to do.
    if not words or words[0] in ('help', 'version', 'completion', 'config', 'alias') or '--help' in args or '-h' in args or words[:2] in (['auth', 'login'], ['auth', 'logout']):
        run(env)
    if env.get('GH_TOKEN') or env.get('GITHUB_TOKEN') or env.get('GH_HOST', 'github.com') != 'github.com':
        run(env)
    signed_in = subprocess.run([real, 'auth', 'token', '--hostname', 'github.com'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=WAIT).returncode == 0
    if signed_in:
        run(env)
    if words[:2] == ['auth', 'token'] or (words[:2] == ['auth', 'status'] and ('-t' in args or '--show-token' in args)):
        raise Refused("the token here is made for each command by your computer, and isn't shown.")
    if words[:2] == ['auth', 'setup-git']:
        print('git is set up for GitHub here already.')
        return
    if shell_alias(real, words[0]):
        raise Refused(f"gh {words[0]} is an alias for a shell command, which isn't given the token: run what it does yourself.")
    repository = named(args)
    if repository is False:
        run(env)
    run({**env, 'GH_TOKEN': home(repository)['token']})


def config(where, *args):
    """git's settings: this user's own (None), or a checkout's."""
    return git(*(['config', '--global'] if where is None else ['-C', where, 'config', '--local']), *args)


def undo():
    """Everything `on` set, and nothing else: whatever else is there is theirs."""
    try:
        with open(SET) as f:
            was = json.load(f)
    except FileNotFoundError:
        return
    for where, key, value in was['set']:
        if where is None or os.path.isdir(where):
            config(where, '--fixed-value', '--unset-all', key, value)
    if was.get('gh'):
        try:
            with open(STAND_IN) as f:
                its = OURS in f.read(4096)
            if its:
                os.remove(STAND_IN)
        except (OSError, UnicodeDecodeError):
            pass
    os.remove(SET)


def has_ssh(checkout):
    """Whether there's an ssh of theirs for github.com: a command, settings or a key of its own, here or in an agent."""
    if os.environ.get('GIT_SSH_COMMAND') or os.environ.get('GIT_SSH') or git('-C', checkout, 'config', '--get', 'core.sshCommand').returncode == 0:
        return True
    for path_ in glob.glob(os.path.join(HOME, '.ssh', '*')):
        try:
            with open(path_, errors='replace') as f:
                text = f.read(65536)
        except OSError:
            continue
        if 'PRIVATE KEY' in text or (os.path.basename(path_) == 'config' and 'github.com' in text.lower()):
            return True
    if os.environ.get('SSH_AUTH_SOCK'):
        try:
            return subprocess.run(['ssh-add', '-l'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5).returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            pass
    return False


def on(own, repositories):
    undo()
    done, gh_ours = [], False
    wanted = {r.lower() for r in repositories}

    def put(where, key, value):
        config(where, '--add', key, value)
        done.append([where, key, value])
        # As it goes: cut short, all of it is known to be taken away.
        with open(SET + '.new', 'w') as f:
            json.dump({'set': done, 'gh': gh_ours}, f)
        os.replace(SET + '.new', SET)

    put(None, 'credential.https://github.com.helper', f"!{shlex.quote(os.path.join(STATE, 'github'))} git")
    # Told which repository it's for, it asks for that one.
    put(None, 'credential.https://github.com.useHttpPath', 'true')
    # A gh of theirs in its place is left there.
    if not os.path.lexists(STAND_IN):
        with open(STAND_IN, 'w') as f:
            f.write('#!/bin/sh\nexec "$HOME/.superego-cloud/github" gh "$@"\n')
        os.chmod(STAND_IN, 0o755)
        gh_ours = True
    # Its own checkout, and where the others are: beside it, or in the home folder.
    folders = {os.path.join(HOME, own)} if own else set()
    folders |= {os.path.dirname(p) for at in ('dev/*/.git', '*/.git') for p in glob.glob(os.path.join(HOME, at)) if os.path.isdir(p)}
    for checkout in sorted(folders):
        lines = git('-C', checkout, 'config', '--local', '--get-regexp', r'^remote\..*\.url$').stdout.decode('utf-8', 'surrogateescape').splitlines()
        addresses = [line.split(' ', 1)[1] for line in lines if ' ' in line]
        if not any((repository_of(a) or '').lower() in wanted for a in addresses):
            continue
        if git('-C', checkout, 'config', '--get', 'push.autoSetupRemote').returncode != 0:
            put(checkout, 'push.autoSetupRemote', 'true')
        if has_ssh(checkout):
            continue
        for host in SSH_HOSTS:
            put(checkout, 'url.https://github.com/.insteadOf', host)
        for address in addresses:
            m = SSH.match(address)
            # As another user than git, which none of those is.
            if m and not any(address.lower().startswith(host) for host in SSH_HOSTS):
                put(checkout, f"url.https://github.com/{m.group(1)}{m.group(2) or ''}.insteadOf", address)
    # What's written down has the stand-in too, set or not.
    with open(SET, 'w') as f:
        json.dump({'set': done, 'gh': gh_ours}, f)


def main():
    what, args = sys.argv[1] if len(sys.argv) > 1 else '', sys.argv[2:]
    try:
        if what == 'git':
            credential(args[0] if args else '')
        elif what == 'gh':
            gh(args)
        elif what == 'on':
            on(args[0], args[1:])
        elif what == 'off':
            undo()
        elif what == 'which':
            found = real_gh()
            print(found or '')
            sys.exit(0 if found else 1)
    except (Refused, subprocess.TimeoutExpired) as why:
        words = str(why) if isinstance(why, Refused) else "git didn't answer."
        print(f'Superego: {words[:1].upper()}{words[1:]}', file=sys.stderr)
        if what == 'git':
            # Nobody else is asked, the user's terminal neither: git ends here.
            print('quit=1')
            sys.stdout.flush()
        else:
            sys.exit(4)


main()
