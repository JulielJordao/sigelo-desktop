/**
 * Marcações de visual da letra, reservadas para o futuro (ex.: `<solo>`, `</solo>`,
 * `<naipe soprano>`, `<cor azul>`). Por enquanto o programa só as ESCONDE na projeção
 * e na busca: o texto entre elas continua aparecendo normalmente.
 *
 * Regras (iguais no Android e no iOS):
 *  - Marcação = `<` + nome começando por letra + (espaço e atributos)? + `>`, numa linha só.
 *    Ex.: `<solo>`, `</solo>`, `<br/>`, `<naipe tenor baixo>`. Não pega "a < b", "<3", "<<".
 *  - Linha que só tinha marcações some (não vira linha em branco).
 *  - Se a remoção deixar duas linhas em branco seguidas, fica uma só (não cria slide vazio).
 *  - Onde a marcação estava entre dois espaços, fica um espaço só. Os outros espaços ficam como a
 *    pessoa escreveu (recuo do refrão, vão de "Trabalhai          e orai").
 *
 * Use SÓ para exibir/buscar. Editores continuam com o texto original, para não apagar
 * as marcações ao salvar.
 */
const TAG = /<\/?\p{L}[\p{L}\p{N}_.:-]*(?:\s[^<>\n]*)?\/?>/gu;
const HAS_TAG = /<\/?\p{L}[\p{L}\p{N}_.:-]*(?:\s[^<>\n]*)?\/?>/u;

/** Tira as marcações da linha; onde havia espaço dos dois lados da marcação, fica um só. */
function removeTags(line: string): string {
  let out = '';
  let last = 0;
  TAG.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG.exec(line)) !== null) {
    out += line.slice(last, m.index);
    last = m.index + m[0].length;
    if (/[ \t]$/.test(out) && /^[ \t]/.test(line.slice(last))) last++;
  }
  return out + line.slice(last);
}

/** A letra tem alguma marcação? */
export const hasLyricMarkup = (text: string | null | undefined): boolean =>
  !!text && text.includes('<') && HAS_TAG.test(text);

/** Letra sem as marcações, pronta para exibir. */
export function stripLyricMarkup(text: string): string;
export function stripLyricMarkup(text: string | null | undefined): string | null | undefined;
export function stripLyricMarkup(text: string | null | undefined) {
  if (!text || !hasLyricMarkup(text)) return text;
  const out: string[] = [];
  let removedLine = false;
  for (const line of text.split('\n')) {
    if (!HAS_TAG.test(line)) {
      const blank = line.trim() === '';
      if (blank && removedLine && (out.length === 0 || (out[out.length - 1] ?? '').trim() === '')) continue;
      out.push(line);
      removedLine = false;
      continue;
    }
    const clean = removeTags(line);
    if (clean.trim() === '') {
      removedLine = true;
      continue;
    }
    out.push(clean.trimEnd());
    removedLine = false;
  }
  return out.join('\n');
}
