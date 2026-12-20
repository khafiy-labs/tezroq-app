"""Advance only one Tezroq issue at a time. Persist a hold across service restarts."""
import json, os, subprocess, sys, time, urllib.request
from pathlib import Path

PROJECT = 'a8563920-9dc1-4739-97b7-8a46ec229e23'
REPO = 'khafiy-labs/tezroq-app'
PLAN = json.loads(Path(__file__).with_name('queue.json').read_text())
MARKER = Path.home() / '.local/state/tezroq/current'
RETRIES = MARKER.with_name('retries.json')
# An agent that hits an error puts its issue back in Backlog. The queue sends
# it back to Todo this many times before it stops and asks for a human.
MAX_RETRIES = 3

def graphql(query, **variables):
    req = urllib.request.Request('https://api.linear.app/graphql',
        json.dumps(dict(query=query, variables=variables)).encode(),
        {'Content-Type':'application/json', 'Authorization':os.environ['LINEAR_API_KEY']})
    with urllib.request.urlopen(req, timeout=25) as res:
        result = json.load(res)
    if result.get('errors'):
        raise RuntimeError('Linear rejected the operation')
    return result['data']

def snapshot():
    data = graphql('''query($id:String!){project(id:$id){issues(first:150){
      pageInfo{hasNextPage} nodes{id identifier title description state{name} parent{identifier}
      team{states{nodes{id name}}}}}}}''', id=PROJECT)['project']['issues']
    if data['pageInfo']['hasNextPage']:
        raise RuntimeError('Project exceeds snapshot limit')
    return {i['identifier']:i for i in data['nodes']}

def decide(rows, previous):
    states = {k:v['state']['name'] for k,v in rows.items()}
    active = {k for k,v in states.items() if v in ('Todo','In Progress')}
    for stage in PLAN:
        parent = stage['parent']
        if any(states[x]!='Done' for x in stage['requires']):
            return 'hold', parent
        for child in stage['children']:
            if rows[child]['parent']['identifier'] != parent:
                return 'hold', child
            if states[child]=='Done':
                continue
            if states[parent] not in ("Backlog","In Progress") or active-{child,parent}:
                return 'hold', child
            if child in active:
                return 'working', child
            if previous==child and states[child]=='Backlog':
                return 'retry', child
            if states[child]!='Backlog':
                return 'hold', child
            return 'Todo', child
        if states[parent]!='Done':
            return ('Done' if states[parent] in ("Backlog","In Progress") else 'hold'), parent
    return 'complete', ''

def merged(key):
    raw = subprocess.check_output(['gh','pr','list','-R',REPO,'--head','codex/'+key,
        '--base','main','--state','merged','--json','mergeCommit,headRepositoryOwner'],
        timeout=30, env={k:v for k,v in os.environ.items() if k!='LINEAR_API_KEY'})
    return any(p['mergeCommit'] and p['headRepositoryOwner']['login']=='khafiy-labs'
               for p in json.loads(raw))

def comment(row, body):
    graphql('''mutation($id:String!,$body:String!){
      commentCreate(input:{issueId:$id,body:$body}){success}}''', id=row['id'], body=body)

def retry(rows, key):
    """Send a returned issue back to Todo, or report once that it is stuck."""
    counts = json.loads(RETRIES.read_text()) if RETRIES.exists() else {}
    n = counts.get(key, 0)
    if n < MAX_RETRIES:
        counts[key] = n + 1
        action = 'Todo'
    elif n == MAX_RETRIES:
        counts[key] = n + 1
        action = 'report'
    else:
        print('stuck', key, flush=True)
        return
    tmp = RETRIES.with_suffix('.tmp')
    tmp.write_text(json.dumps(counts))
    tmp.replace(RETRIES)
    if action == 'Todo':
        print('retry', key, n + 1, flush=True)
        change(rows[key], 'Todo')
    else:
        print('stuck', key, flush=True)
        comment(rows[key], f'Navbat to‘xtadi: {key} {MAX_RETRIES} marta qayta yuborildi, lekin agent uni yana Backlogga qaytardi. '
                'Odam tekshirishi kerak. Tuzatilgach vazifani Todo ga o‘tkazing.')

def tick():
    rows = snapshot()
    prev = MARKER.read_text().strip() if MARKER.exists() else ''
    action, key = decide(rows, prev)
    print(action, key, flush=True)
    if action == 'retry':
        retry(rows, key)
        return
    if action in ('hold','complete'):
        return
    if prev and prev != key and (rows[prev]['state']['name']!='Done' or not merged(prev)):
        raise RuntimeError('Previous merge not confirmed')
    if action in ('Todo','working'):
        MARKER.parent.mkdir(parents=True,exist_ok=True)
        tmp = MARKER.with_suffix('.tmp')
        tmp.write_text(key)
        tmp.replace(MARKER)
    if action=='working':
        return
    change(rows[key], action)

def change(row, action):
    state = next(s['id'] for s in row['team']['states']['nodes'] if s['name']==action)
    result = graphql('''mutation($id:String!,$state:String!){
      issueUpdate(id:$id,input:{stateId:$state}){success}}''', id=row['id'], state=state)
    if not result['issueUpdate']['success']:
        raise RuntimeError('Linear did not update the issue')

if __name__=='__main__':
    if '--check' in sys.argv:
        print(decide(snapshot(), ''))
    else:
        while True:
            try:
                tick()
            except Exception as error:
                print('Queue paused:',type(error).__name__,str(error)[:140],flush=True)
            time.sleep(60)
