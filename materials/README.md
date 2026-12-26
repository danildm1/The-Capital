# Материалы

Здесь лежат тексты платных материалов (по одному файлу на направление). **Эта папка не публикуется на сайте** (сайт отдаётся только из `public/`), а в Git эти файлы не попадают (см. `.gitignore`).

| Файл | slug | Команда |
|---|---|---|
| `foundations.txt` | foundations | `npm run material:foundations` |
| `business.txt` | business | `npm run material:business` |
| `capital.txt` | capital | `npm run material:capital` |
| `casefiles.txt` | casefiles | `npm run material:casefiles` |
| `playbook.txt` | playbook | `npm run material:playbook` |

1. Откройте файл направления, удалите строку с `[[ЗАПОЛНИТЬ]]` и вставьте текст. Оформление: `ПРИМЕР-ФОРМАТА.txt`.
2. Выполните команду из таблицы. Появятся `<имя>.preview.html` (откройте в браузере и прочитайте) и `<имя>.sql`.
3. Содержимое `.sql` вставьте в Supabase → SQL Editor → Run.

Править текст позже: меняете `.txt`, снова команда и новый SQL. Читатели сразу видят обновление.
Резервная копия: сами `.txt` храните у себя (облако или приватный репозиторий): сайт хранит только готовый HTML в базе.
