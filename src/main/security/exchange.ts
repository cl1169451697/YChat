import { directorySync, owned } from '../platform/files'
import { nodeExchange } from './node-exchange'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ErrorCode, isId } from '@shared/contracts'
import { physicalKey, requireSafe, sha256, withParent, WorkspaceIdentity, type FileRecord } from '../workspace'

// Only generated IDs cross the journal boundary. All version and quarantine
// directories are private, on the same volume, outside the project's tree.
const dirFlags = constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY
function directory(path: string, create = false) {
  if (create) {
    mkdirSync(path, { mode: 0o700 })
    directorySync(dirname(path))
  }
  const stat = lstatSync(path)
  requireSafe(stat.isDirectory() && owned(path,stat,0o077) &&
    realpathSync.native(path) === path)
  return path
}

function privateDir(root: string, id: string, create = false) {
  requireSafe(isId(id))
  const versions = join(directory(root), 'versions')
  directory(versions, create && !lstatSync(versions, { throwIfNoEntry: false }))
  const parent = directory(join(versions, id), create)
  if (create) return directory(join(parent, randomUUID()), true)
  const names = readdirSync(parent)
  requireSafe(names.length === 1 && isId(names[0]))
  return directory(join(parent, names[0]))
}

export function saveVersion(root: string, text: string) {
  const id = randomUUID()
  const dir = privateDir(root, id, true)
  writeFileSync(join(dir, 'content'), text, { mode: 0o400, flag: 'wx', flush: true })
  directorySync(dir)
  readVersion(root, id, sha256(text))
  return id
}

export function readVersion(root: string, id: string, hash: string) {
  const path = join(privateDir(root, id), 'content')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd, { bigint: true })
    requireSafe(stat.isFile() && stat.nlink === 1n && stat.size <= 262144n && owned(path,lstatSync(path),0o377) && realpathSync.native(path) === path)
    const bytes = readFileSync(fd)
    requireSafe(sha256(bytes) === hash && sha256(bytes.toString()) === hash &&
      fstatSync(fd, { bigint: true }).ctimeNs === stat.ctimeNs &&
      physicalKey(lstatSync(path, { bigint: true })) === physicalKey(stat))
    return bytes.toString()
  } finally { closeSync(fd) }
}

// Fixed system helper. No shell, PATH resolution, user site packages, imports
// from cwd, target absolute paths from a model, unlink or overwrite rename.
// fd 3 = pinned project parent, fd 4 = private same-volume staging directory.
// Atomic exchange *directly* into quarantine also preserves a late-writing FD.
const helper = String.raw`
import ctypes as c, errno, hashlib, json, os, stat, sys
lib = c.CDLL(None, use_errno=True)
mac = sys.platform == 'darwin'
rename = lib.renameatx_np if mac else lib.renameat2
req = json.load(sys.stdin)
name = req['leaf']
def check(ok):
    if not ok: raise ValueError()
def key(st): return str(st.st_dev)+':'+str(st.st_ino)
def verify_dirs():
    for fd, path in [(3, req['parent']), (4, req['privateDir'])]:
        check(os.path.realpath(path)==path and key(os.lstat(path))==key(os.fstat(fd)))
    check(os.fstat(3).st_dev == os.fstat(4).st_dev and key(os.fstat(3)) == req['parentKey'])
    check(key(os.lstat(req['root'])) == req['rootKey'])
def inspect(fd):
    st = os.fstat(fd)
    check(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and st.st_nlink==1 and st.st_size<=262144)
    check(not st.st_mode & 0o7111)
    if mac:
        check(not st.st_flags and lib.flistxattr(fd,None,0,0)==0)
        lib.acl_get_fd_np.restype = c.c_void_p
        c.set_errno(0)
        check(not lib.acl_get_fd_np(fd,256) and c.get_errno()==errno.ENOENT)
    else: check(lib.flistxattr(fd,None,0)==0)
    data = os.pread(fd,262145,0)
    check(len(data)==st.st_size and st.st_ctime_ns==os.fstat(fd).st_ctime_ns)
    return dict(key=key(st),size=st.st_size,mtime=str(st.st_mtime_ns),ctime=str(st.st_ctime_ns),
      sha256=hashlib.sha256(data).hexdigest(),mode=stat.S_IMODE(st.st_mode),uid=st.st_uid,gid=st.st_gid)
def probe(fd, leaf):
    try: return inspect(os.open(leaf,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd))
    except FileNotFoundError: return None
def same(a,b): return all(a[k]==b[k] for k in a if k!='ctime')
verify_dirs()
old = probe(3,name)
expected = req['expected']
check((old is None and expected is None) or (old and expected and all(old[k]==expected[k] for k in old)))
if req['checkOnly']: sys.exit(0)
new = None
if req['text'] is not None:
    fd = os.open('entry',os.O_RDWR|os.O_CREAT|os.O_EXCL,0o600,dir_fd=4)
    data = req['text'].encode('utf8')
    check(os.write(fd,data)==len(data))
    if old: os.fchown(fd,-1,old['gid'])
    os.fchmod(fd,req['mode'])
    os.fsync(fd)
    new = inspect(fd)
    check(new['sha256']==hashlib.sha256(data).hexdigest() and new['mode']==req['mode'])
    if old: check(new['gid']==old['gid'])
os.fsync(4)
verify_dirs()
check(probe(3,name)==old and probe(4,'entry')==new and (new or old))
a,b = (4,3) if new else (3,4)
src,dst = (b'entry',os.fsencode(name)) if new else (os.fsencode(name),b'entry')
flags = 2 if old and new else (4 if mac else 1)
check(rename(a,src,b,dst,flags)==0)
os.fsync(3)
os.fsync(4)
verify_dirs()
installed = probe(3,name)
saved = probe(4,'entry')
check(same(installed,new) if new else installed is None)
check(same(saved,old) if old else saved is None)
print(json.dumps(dict(installed=installed,saved=saved)))
`

export type Metadata = Omit<FileRecord, 'gitBlob' | 'path' | 'executable'>
export type Displaced = { id: string; meta: Metadata }
export function checkSaved(root: string, saved: Displaced) {
  const path = join(privateDir(root, saved.id), 'entry')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd, { bigint: true })
    const m = saved.meta
    requireSafe(stat.isFile() && stat.nlink === 1n && stat.size === BigInt(m.size) && stat.size <= 262144n &&
      physicalKey(stat) === m.key && String(stat.ctimeNs) === m.ctime && String(stat.mtimeNs) === m.mtime &&
      sha256(readFileSync(fd)) === m.sha256 && stat.ctimeNs === fstatSync(fd, { bigint: true }).ctimeNs &&
      physicalKey(lstatSync(path, { bigint: true })) === m.key, ErrorCode.PUBLICATION_UNCERTAIN)
  } finally { closeSync(fd) }
}

export function exchange(root: WorkspaceIdentity, store: string, path: string, parentKey: string,
                         expected: FileRecord | null, operation?: { id: string; text: string | null; mode: number }) {
  const vault = WorkspaceIdentity.resolve(store)
  requireSafe(!vault.overlaps(root) && vault.physicalKey.split(':')[0] === root.physicalKey.split(':')[0])
  const privatePath = operation ? privateDir(store, operation.id, true) : directory(store)
  return withParent(root, path, (parent, leaf, fd) => {
    if (process.platform === 'win32') {
      return nodeExchange(join(parent,leaf),privatePath,parentKey,expected,() => {
        root.verify()
        vault.verify()
      },operation)
    }
    requireSafe(fd !== null)
    const archive = openSync(privatePath, dirFlags)
    try {
      const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-S', '-c', helper], {
        cwd: '/', env: { LC_ALL: 'C' }, shell: false, timeout: 5000, killSignal: 'SIGKILL',
        stdio: ['pipe', 'pipe', 'ignore', fd, archive], encoding: 'utf8',
        input: JSON.stringify({ ...operation, checkOnly: !operation, leaf, parent, parentKey, expected,
          root: root.canonicalPath, rootKey: root.physicalKey, privateDir: privatePath }),
      })
      requireSafe(!result.error && result.status === 0, operation ? ErrorCode.PUBLICATION_UNCERTAIN : ErrorCode.UNSAFE_PATH)
      if (operation) return JSON.parse(result.stdout) as { installed: Metadata | null; saved: Metadata | null }
      return null
    } finally { closeSync(archive) }
  })
}
