#!/usr/bin/env python3
# git and gh on this VM, asking the user's computer for GitHub access as each is run: `superego ask-home` there answers
# with a token for one repository, good for an hour at most, or says why not. It's handed to that git or gh and kept
# nowhere: not in a file, nor any other process's environment. git runs it as its credential helper for
# https://github.com (`github git get`); ~/.local/bin/gh is `github gh …`, which runs the real gh.
#
# What a project's setup or the VM's environment brought wins: another credential helper (then this one gives nothing,
# as git would have that helper keep it), a token in the environment, a gh that's signed in.
import json, os, re, subprocess, sys
from urllib.parse import urlsplit

HOME = os.path.expanduser('~')
STATE = os.path.join(HOME, '.superego-cloud')
WAIT = 30
OURS = 'superego-cloud/github'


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


ADDRESS = re.compile(r'^(?:https?://(?:[^/@]*@)?github\.com/|(?:ssh://)?git@github\.com[:/]|github\.com/)?([\w.-]+/[\w.-]+?)(?:\.git)?/?$', re.I)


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
        m = ADDRESS.match(said)
        return m.group(1) if m else False
    # A folder's or another host's says nothing: home knows it when there's only one.
    origin = git('config', '--get', 'remote.origin.url').stdout.decode('utf-8', 'replace').strip()
    m = ADDRESS.match(origin) if 'github.com' in origin.lower() else None
    return m.group(1) if m else None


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
    repository = named(args)
    if repository is False:
        run(env)
    run({**env, 'GH_TOKEN': home(repository)['token']})


def main():
    what, args = sys.argv[1] if len(sys.argv) > 1 else '', sys.argv[2:]
    try:
        if what == 'git':
            credential(args[0] if args else '')
        elif what == 'gh':
            gh(args)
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
