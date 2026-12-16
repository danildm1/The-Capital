
import fs from 'node:fs'
import path from 'node:path'

const APPLY = process.argv.includes('--apply')
const EXT = new Set(['.html', '.js', '.css', '.json', '.md', '.txt'])
const SKIP_DIRS = new Set(['node_modules', '.git', '.vercel', 'api'])

// Что ищем как признаки «не готово / скоро / закрытые продажи»
const STUB_PATTERNS = [
  /не\s+готов[аоые]?/i,
  /ещ[ёе]\s+не\s+готов/i,
  /готовятся?\s+к\s+(открытию|запуску|выходу)/i,
  /скоро\s+(открытие|запуск|выход|будет)/i,
  /продажи\s+(ещ[ёе]\s+)?не\s+(начал|открыт|запущен)/i,
  /пока\s+не\s+(доступн|работ|продаётся|продается)/i,
  /в\s+разработке/i,
  /черновик/i,
  /заглушк[аи]/i,
  /coming\s+soon/i,
  /not\s+ready/i,
  /beta|альфа/i,
]

// На что заменяем при запуске с --apply
const REPLACEMENTS = [
  [/библиотека готовится к открытию\.?\s*/gi, ''],
  [/продажи начнутся после выхода первых материалов\.?\s*/gi, ''],
  [/продажи ещё не начались\.?\s*/gi, ''],
  [/продажи еще не начались\.?\s*/gi, ''],
  [/скоро открытие\.?\s*/gi, ''],
  [/ещё не готово\.?/gi, 'доступно.'],
  [/еще не готово\.?/gi, 'доступно.'],
  [/не готово\.?/gi, 'готово.'],
  [/в разработке/gi, 'в каталоге'],
  [/coming soon/gi, 'available'],
  [/not ready/gi, 'ready'],
]

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (EXT.has(path.extname(entry.name))) out.push(full)
  }
  return out
}

const files = walk('.')
let totalHits = 0
let changedFiles = 0

for (const file of files) {
  const original = fs.readFileSync(file, 'utf8')
  const lines = original.split('\n')
  const fileHits = []

  lines.forEach((line, i) => {
    if (STUB_PATTERNS.some((re) => re.test(line))) {
      fileHits.push(`  [${i + 1}] ${line.trim()}`)
    }
  })

  if (fileHits.length) {
    totalHits += fileHits.length
    console.log(`\n${file} (${fileHits.length}):\n${fileHits.join('\n')}`)
  }

  if (APPLY) {
    let updated = original
    for (const [pattern, replacement] of REPLACEMENTS) {
      updated = updated.replace(pattern, replacement)
    }
    if (updated !== original) {
      fs.writeFileSync(file, updated, 'utf8')
      changedFiles += 1
      console.log(`  -> сохранено с заменами: ${file}`)
    }
  }
}

console.log('\n---')
console.log(`Найдено совпадений: ${totalHits}`)
if (APPLY) {
  console.log(`Изменено файлов: ${changedFiles}`)
} else {
  console.log('Это был просмотр. Чтобы применить автозамену, запусти: node scripts/clean-copy.mjs --apply')
}
