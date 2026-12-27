// Static imports and named function/const exports only. The distributed CLI is
// the same source, wrapped to keep the two browser modules' scopes separate.
function wrap(source) {
  const names = []
  const code = source.replace(/^export ((?:async )?(?:function|const) (\w+))/gm, (_, decl, name) => {
    names.push(name)
    return decl
  })
  if (!names.length || /^(import|export) /m.test(code)) throw Error('Unexpected module format')
  return '(() => {\n' + code + '\nreturn { ' + names.join(', ') + ' }\n})()'
}
export function bundle(cli, engine, renderer) {
  const script = cli.replace(/^import \* as engine from .+$/m, () => 'const engine = ' + wrap(engine))
    .replace(/^import \{ handout \} from .+$/m, () => 'const { handout } = ' + wrap(renderer))
  if (/^import .+ from ['"](?!node:)/m.test(script)) throw Error('Unexpected dependency')
  return script
}
