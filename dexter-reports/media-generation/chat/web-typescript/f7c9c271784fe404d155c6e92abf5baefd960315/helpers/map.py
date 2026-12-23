import json,re,glob,os,sys
E=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
st=json.load(open('/private/tmp/claude-501/s/198593537894/scratchpad/chat-state.txt'))
mapping=st['state']['mapping']
idre=re.compile(r'MGCH-[CW]-\d{3}\.\d+')
res={c:[] for c in mapping}
def add(title,status,src):
    for c in set(idre.findall(title)):
        if c in res: res[c].append({'src':src,'status':status,'title':title})
for f in sorted(glob.glob(E+'/daemon-chat/*.log')):
    for line in open(f):
        m=re.match(r'\s*(not ok|ok) \d+ - (.*)',line)
        if m and idre.search(m.group(2)):
            add(m.group(2).strip(),'pass' if m.group(1)=='ok' else 'fail','daemon-chat/'+os.path.basename(f))
w=json.load(open(E+'/web-run1.json'))
for f in w['testResults']:
    for a in f['assertionResults']:
        if idre.search(a['title']):
            add(a['title'], {'passed':'pass','failed':'fail'}.get(a['status'],a['status']), os.path.relpath(f['name'],'/Users/manish/Documents/TurboLLM/turbollm/web'))
json.dump(res,open(E+'/criterion-tests.json','w'),indent=1)
from collections import Counter
summ=Counter()
for c,v in res.items():
    r='not run' if not v else ('pass' if all(x['status']=='pass' for x in v) else 'fail')
    summ[r]+=1
    if r!='pass': print(c,r,v)
print(summ)
