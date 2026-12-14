"""F-AI knowledge-only snapshot. Never restores to production. Run via the systemd unit."""
import subprocess as sp, pathlib, os, sys, re, stat, datetime, shutil, tempfile, hashlib, secrets, fcntl
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
P=pathlib.Path
store=P('/var/backups/fai-kb-private')
keyfile=P('/etc/fai-kb-snapshot.key')
tables=('knowledge_bases','knowledge_categories','knowledge_grants','documents','document_chunks','knowledge_versions','knowledge_statistics','knowledge_acceptance_cases','knowledge_passages','kb_profiles','workspace_knowledge_bookmarks')
MAGIC=b'FAIKB1\0'
cap=900*1024*1024
def check(ok):
    if not ok:raise RuntimeError('verification failed')
def strict(p,mode):
    check(p.resolve()==p and p.stat().st_uid==0 and stat.S_IMODE(p.stat().st_mode)==mode)
def catalog():
    return sorted([p for p in store.iterdir() if re.fullmatch('snapshot-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}[.]gcm',p.name)])
def decrypt(p,proc=None):
    strict(p,0o600)
    with p.open('rb') as inp:
        check(inp.read(len(MAGIC))==MAGIC)
        nonce=inp.read(12)
        length=inp.seek(-16,2)-len(MAGIC)-12
        tag=inp.read(16)
        check(length>0 and length<cap)
        ctx=Cipher(algorithms.AES(key),modes.GCM(nonce,tag)).decryptor()
        ctx.authenticate_additional_data(MAGIC)
        inp.seek(len(MAGIC)+12)
        sha=hashlib.sha256()
        while length:
            data=inp.read(min(65536,length));check(data);length-=len(data)
            raw=ctx.update(data);sha.update(raw)
            if proc:proc.stdin.write(raw)
        ctx.finalize()
        return sha.digest()
def pipe(p,args,mode):
    # Authenticate before forwarding any plaintext. Files and directory are root-only.
    original=decrypt(p)
    with sp.Popen(args,stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.DEVNULL,cwd='/',env={'PATH':'/usr/bin:/bin','LC_ALL':'C'}) as proc:
        try:
            check(decrypt(p,proc)==original)
            proc.stdin.close()
        except BrokenPipeError:
            if mode!='list':raise
        result=proc.stdout.read(1048576)
        check(proc.wait(timeout=150)==0)
    if mode=='list':
        check(all(('TABLE DATA public '+t+' ').encode() in result for t in tables))
    if mode=='drill':
        status=result.decode('ascii').strip()
        check(re.fullmatch(r'RECOVERED [0-9]+ [0-9]+ [0-9]+ [0-9]+',status))
        print(status)
def validate(p):
    pipe(p,['/usr/bin/pg_restore','--list'],'list')
    pipe(p,['/usr/bin/pg_restore','--no-owner','--no-privileges','--file=/dev/null'],'read')
def backup():
    check(shutil.disk_usage(store).free>6*1024**3)
    args=['/usr/bin/setpriv','--reuid=postgres','--regid=postgres','--init-groups','--no-new-privs','/usr/bin/pg_dump','--no-password','--lock-wait-timeout=2500','--no-owner','--no-privileges','--no-security-labels','--no-comments','-Fc','-Z','3','-d','fai']
    for t in tables:args+=['--table','public.'+t]
    stamp=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    file=store/('snapshot-'+stamp+'-'+secrets.token_hex(4)+'.gcm')
    pending=store/('.'+file.name+'.tmp')
    try:
        with pending.open('xb') as f:
            nonce=secrets.token_bytes(12)
            ctx=Cipher(algorithms.AES(key),modes.GCM(nonce)).encryptor()
            ctx.authenticate_additional_data(MAGIC)
            f.write(MAGIC+nonce)
            with sp.Popen(args,stdout=sp.PIPE,stderr=sp.DEVNULL,cwd='/',env={'PATH':'/usr/bin:/bin','LC_ALL':'C'}) as proc:
                while True:
                    part=proc.stdout.read(65536)
                    if not part:break
                    check(f.tell()+len(part)<cap)
                    f.write(ctx.update(part))
                check(proc.wait(timeout=40)==0)
            f.write(ctx.finalize());f.write(ctx.tag);f.flush();os.fsync(f.fileno())
        validate(pending)
        os.replace(pending,file)
        fd=os.open(store,os.O_DIRECTORY)
        try:os.fsync(fd)
        finally:os.close(fd)
        for p in catalog()[:-7]:
            strict(p,0o600)
            if p.is_file():p.unlink()
        print('Knowledge snapshot encrypted and verified, tables',len(tables),'retained',len(catalog()))
    finally:
        if pending.exists():pending.unlink()
def drill(p):
    validate(p)
    program="""set -eu
export PATH=/usr/lib/postgresql/16/bin:/usr/bin:/bin
cd "$RUNTIME_DIRECTORY"
export PGDATA="$RUNTIME_DIRECTORY/db"
initdb -U kblab --no-sync --no-locale -E UTF8 --auth-local=trust --auth-host=reject -D "$PGDATA" </dev/null >/dev/null 2>&1
pg_ctl -l "$RUNTIME_DIRECTORY/postgres.log" -o "-k $RUNTIME_DIRECTORY -c listen_addresses='' -c shared_buffers=16MB -c max_connections=8 -c fsync=off" -w start </dev/null >/dev/null 2>&1
trap 'pg_ctl -w -m fast stop >/dev/null' EXIT
export PGHOST="$RUNTIME_DIRECTORY" PGUSER=kblab
pg_restore -d postgres --section=pre-data --section=data --exit-on-error --no-owner --no-privileges --single-transaction 2>"$RUNTIME_DIRECTORY/import.log"
psql -X -At -v ON_ERROR_STOP=1 -d postgres -c "SELECT concat_ws(' ','RECOVERED',(select count(*) from pg_tables where schemaname='public'),(select count(*) from documents),(select count(*) from document_chunks),(select count(*) from knowledge_passages))"
"""
    name='faikbdrill'+secrets.token_hex(4)
    args=['/usr/bin/systemd-run','--wait','--pipe','--quiet','--collect','--unit='+name]
    for opt in ['DynamicUser=yes','NoNewPrivileges=yes','PrivateTmp=yes','PrivateNetwork=yes','ProtectHome=yes','ProtectSystem=strict','RuntimeDirectory='+name,'RuntimeDirectoryMode=0700','RuntimeMaxSec=150','MemoryMax=350M','CPUQuota=60%']:
        args+=['-p',opt]
    pipe(p,args+['/bin/bash','-c',program],'drill')
try:
    os.umask(0o077)
    check(os.geteuid()==0 and __debug__)
    strict(store,0o700);strict(keyfile,0o600)
    lock=(store/'job.lock').open('a')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    key=keyfile.read_bytes();check(len(key)==32)
    if sys.argv[1:]==['backup']:backup()
    elif sys.argv[1:]==['drill']:drill(catalog()[-1])
    elif sys.argv[1:]==['verify']:validate(catalog()[-1]);print('Snapshot verified')
    else:raise ValueError()
except Exception as e:
    import traceback
    print('Knowledge snapshot failed',type(e).__name__,[x.lineno for x in traceback.extract_tb(e.__traceback__)][-4:],file=sys.stderr)
    sys.exit(1)
