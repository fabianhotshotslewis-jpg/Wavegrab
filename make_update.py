# Builds the app/ folder that WAVEGRAB downloads updates from: the app files plus manifest.json.
import json,hashlib,shutil,os,sys
src=os.path.dirname(os.path.abspath(__file__)); out=sys.argv[1] if len(sys.argv)>1 else os.path.join(src,'app')
FILES=['main.js','preload.js','index.html','clean.js','clean-ui.js','split.js','sorter.js','sorter-worker.js','genre.js','updater.js','icon.png','package.json']
os.makedirs(out,exist_ok=True)
for f in os.listdir(out): os.remove(os.path.join(out,f))
man={'version':json.load(open(os.path.join(src,'package.json')))['version'],'minShell':'1.4.0','files':{}}
for f in FILES:
    shutil.copy(os.path.join(src,f),os.path.join(out,f))
    man['files'][f]=hashlib.sha256(open(os.path.join(out,f),'rb').read()).hexdigest()
json.dump(man,open(os.path.join(out,'manifest.json'),'w'),indent=1)
print('update folder ready:',man['version'],len(FILES),'files')
