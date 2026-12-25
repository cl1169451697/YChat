export { sensitive as protectedName } from '../workspace/identity'

export function protectedContent(value: string) {
  return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|-----BEGIN [A-Z ]*PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}|AKIA[A-Z0-9]{16}|Bearer\s+\S+|(?:password|passwd|secret|authorization|credential|token|access[-_]?key|api[-_]?key|private[-_]?key)["']?\s*[:=]\s*\S|:\/\/\S+:\S+@/iu.test(value.normalize('NFKC'))
}
