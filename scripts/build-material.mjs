// Превращает текст материала (.txt) в безопасный HTML и SQL для загрузки в закрытую таблицу materials.
//
//   node scripts/build-material.mjs materials/foundations.txt foundations
//   node scripts/build-material.mjs materials/foundations.txt foundations --draft   (загрузить как черновик, не публиковать)
//
// Создаёт рядом: foundations.sql (вставить в Supabase → SQL Editor) и foundations.preview.html (открыть в браузере и прочитать
// до загрузки). Скрипт сам проверяет, что ни один абзац исходного текста не потерялся.

import fs from 'node:fs'

const [, , input, slug, ...flags] = process.argv
if (!input || !slug || !/^[a-z0-9-]{2,40}$/.test(slug)) { console.error('Использование: node scripts/build-material.mjs файл.txt slug [--draft]'); process.exit(2) }
const draft = flags.includes('--draft')

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const raw = fs.readFileSync(input, 'utf8').replace(/\r\n?/g, '\n')
if (raw.includes('[[ЗАПОЛНИТЬ]]')) { console.error('В файле остался маркер [[ЗАПОЛНИТЬ]]: вставьте текст материала и удалите эту строку.'); process.exit(1) }
const lines = raw.split('\n').map((l) => l.trim())

const isSep = (l) => /^[⸻—–-]{1,3}$/.test(l)
const H2 = [/^Введение\./, /^ЧАСТЬ [IVXLC]+\./, /^ЗАКЛЮЧЕНИЕ\./, /^ПРАКТИЧЕСКИЙ БЛОК$/]
const H3_EXACT = new Set(['Контрольные вопросы', 'Итоговый принцип'])
const isNumItem = (l) => /^\d{1,2}\. /.test(l)
const endsPunct = (l) => /[.:;?!,)»]$/.test(l)
const isFormula = (l) => /[=≈]/.test(l) && l.length < 170
const isNumTitle = (l) => isNumItem(l) && !endsPunct(l) && l.length < 120
const isSub = (l) => l.length <= 90 && !endsPunct(l) && !/^[*•-] /.test(l) && !isNumItem(l)

// --- обложка: всё до первого разделителя ---
let i = 0
while (i < lines.length && !lines[i]) i++
const cover = []
while (i < lines.length && !isSep(lines[i])) { if (lines[i]) cover.push(lines[i]); i++ }
const title = cover[1] || cover[0] || slug
const subtitle = cover[2] || ''
const tagline = cover[3] || ''

// --- подвал: последний разделитель и всё после него ---
let end = lines.length
for (let k = lines.length - 1; k > i; k--) if (isSep(lines[k])) { end = k; break }
const footer = lines.slice(end + 1).filter(Boolean)

const body = lines.slice(i, end)
const out = []
const audit = { h2: 0, h3: 0, h4: 0, p: 0, ul: 0, ol: 0, formula: 0, ambiguous: [] }
let slugN = 0
const idFor = () => `s${++slugN}`
let list = null
const flush = () => { if (list) { out.push(`<${list.tag}>${list.items.map((t) => `<li>${esc(t)}</li>`).join('')}</${list.tag}>`); audit[list.tag]++; list = null } }

for (const l of body) {
  if (!l || isSep(l)) { flush(); continue }
  if (/^[*•] /.test(l)) { if (!list || list.tag !== 'ul') { flush(); list = { tag: 'ul', items: [] } } list.items.push(l.replace(/^[*•] /, '')); continue }
  if (isNumItem(l) && !isNumTitle(l)) { if (!list || list.tag !== 'ol') { flush(); list = { tag: 'ol', items: [] } } list.items.push(l.replace(/^\d{1,2}\. /, '')); continue }
  flush()
  if (H2.some((r) => r.test(l))) { out.push(`<h2 id="${idFor()}">${esc(l)}</h2>`); audit.h2++; continue }
  if (isNumTitle(l) || /^Практическое задание №/.test(l) || H3_EXACT.has(l)) { out.push(`<h3 id="${idFor()}">${esc(l)}</h3>`); audit.h3++; continue }
  if (isFormula(l)) { out.push(`<p class="formula">${esc(l)}</p>`); audit.formula++; continue }
  if (isSub(l)) { out.push(`<h4>${esc(l)}</h4>`); audit.h4++; if (l.length > 60) audit.ambiguous.push(`подзаголовок? «${l}»`); continue }
  out.push(`<p>${esc(l)}</p>`); audit.p++
}
flush()

const html = out.join('\n') + (footer.length ? `\n<hr>\n<p class="mat-foot">${footer.map(esc).join('<br>')}</p>` : '')

// --- проверка целостности: текст на выходе == текст на входе (кроме разделителей и обложки) ---
const norm = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/[\s*•]+/g, ' ').replace(/(^| )\d{1,2}\. /g, ' ').trim()
const visible = (h) => norm(h.replace(/<\/(p|li|h2|h3|h4)>/g, ' ').replace(/<br>/g, ' ').replace(/<[^>]+>/g, ' '))
const expected = norm([...body, ...footer].filter((l) => l && !isSep(l)).join(' '))
const got = visible(html)
if (got !== expected) {
  const a = got.split(' '), b = expected.split(' ')
  let k = 0; while (k < a.length && a[k] === b[k]) k++
  console.error('ОШИБКА целостности: текст на выходе не совпадает со входом около слов:', b.slice(Math.max(0, k - 3), k + 6).join(' ')); process.exit(1)
}
if (html.includes('$capital_html$') || title.includes('$capital_title$')) { console.error('В тексте встретилась служебная последовательность $capital_…$'); process.exit(1) }

const base = input.replace(/\.[^.]+$/, '')
const sql = `-- Материал «${title}» (${slug}). Сформировано scripts/build-material.mjs.
insert into public.materials (product_id, title, version, published, content_html)
select id, $capital_title$${title}$capital_title$, 1, ${draft ? 'false' : 'true'}, $capital_html$${html}$capital_html$
from public.products where slug = '${slug}'
on conflict (product_id, version) do update
  set title = excluded.title, content_html = excluded.content_html, published = excluded.published;
`
fs.writeFileSync(`${base}.sql`, sql)
const cssPath = ['public/styles.css', 'styles.css'].find((p) => fs.existsSync(p))
const css = cssPath ? fs.readFileSync(cssPath, 'utf8') : ''
fs.writeFileSync(`${base}.preview.html`, `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Предпросмотр: ${esc(title)}</title><style>${css}</style><body><main class="wrap"><article class="mat"><header class="mat-head"><p class="mat-kicker">${esc(cover[0] || '')}</p><h1>${esc(title)}</h1><p class="mat-sub">${esc(subtitle)}</p><p class="mat-tag">${esc(tagline)}</p></header>${html}</article></main></body></html>`)

console.log(`Готово: ${base}.sql и ${base}.preview.html`)
console.log(`Элементов: разделов ${audit.h2}, глав ${audit.h3}, подзаголовков ${audit.h4}, абзацев ${audit.p}, списков ${audit.ul + audit.ol}, формул ${audit.formula}. Проверка целостности текста: пройдена.`)
if (audit.ambiguous.length) { console.log('Проверьте в предпросмотре (возможно, это не подзаголовки):'); audit.ambiguous.forEach((a) => console.log('  - ' + a)) }
