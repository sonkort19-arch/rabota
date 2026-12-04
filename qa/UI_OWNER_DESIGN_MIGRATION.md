# Переход на единственный существующий дизайн владельца

Базовая версия: `7ba4e96b00ab1db5e2174ebc346b74e338664045`. Ветка `ui/use-owner-design`, независимая от PR #154.

## Выполнено в этом пакете

- Общая форма создания заказа: удалены переключение `master-quick`, альтернативные декоративные элементы и три файла альтернативного оформления/степперов; сохранена существующая форма владельца и её исходные общие CSS.
- Назначение мастера, запрет редактирования мастером, ограничения статуса и оплаты, внутреннего комментария и расчёта цены сохранены. Особые проверки пересечения с рассчитанной длительностью и 4 предложения времени сохранены отдельным параметром данных, а не классом оформления.
- Занятость (точное/расчётное время) отображается тем же существующим компонентом `.oa-booking-row`, без создания альтернативного дизайна.
- Удалены мёртвые ролевые CSS-переопределения формы в mobile-order-form.css; обновлены версии затронутых публичных ресурсов для PWA.
- Добавлена браузерная проверка вычисленных стилей общей формы в существующей матрице owner/manager/master и проверка ограничений, с синтетическими данными. Удалены проверки упразднённого дизайна, но сохранены проверки бизнес-правил и расчётной занятости.

## Следующие области (не выполнены)

Карточки и детали заказа (orders-list.js / master-ui.js / master-order-sheet.css), календарь (master-calendar-* и общая область), мобильная навигация (redesign.js / money-workspace.js), платежи/отчёты и настройки. Для каждой области необходимо переиспользовать существующий компонент владельца там, где он эквивалентен, сохраняя различия полномочий и функции без эквивалента. Не удалять ролевые проверки или CSS, управляющий допустимой видимостью данных. Не переносить PR #154.

## Выпуск

NO_GO до прохождения CI, визуальной проверки и разрешения владельца. Проверить на iPhone/PWA, в Chromium и WebKit, включая создание заказов, календарь и запрет записи при пересечении через полночь. Отдельно проверить конфликты с PR #153. Не изменять main, production или базу данных. Откат — возврат к базовому коммиту или revert данного изменения в ветке.

## Второй пакет

- Реализован общий рендерер карточки `makeCompactOwnerOrder` и существующий `.rd-order-dialog` для всех ролей. Дублированная разметка и `master-order-sheet.css` удалены. Мастер открывает только собственный назначенный заказ; действующие кнопки мастерского RPC и оплаты перемещаются в существующий футер владельца, без копирования обработчиков. Сохранены звонок, карта, WhatsApp, комментарии, история переноса и открытие из истории оплат/уведомлений.
- Удалены селекторы упразднённой карточки мастера из прежних CSS, сохранены оставшиеся общие селекторы. Сравнение фактически вычисляемого оформления карточек добавлено в браузерную матрицу. Старые тесты отдельного макета заменены проверками общей реализации, проверки полномочий сохранены.
- Проверка предыдущего SHA формы заказа: 11/12 workflows успешны, один тайм-аут PWA WebKit. Новый SHA требует самостоятельного CI; не считать выпуск разрешённым.

### Shared application navigation and dashboard
- Extracted the existing owner navigation builder; all roles mount the same sidebar, mobile dock, icon and overflow menu components. Legacy master IDs remain only as router/test hooks. Master modules and permission gates are unchanged.
- Master home now calls the existing owner stat renderer and icon factory. Removed the separate master navigation glyph and overflow stylesheet. The owner's card density selector applies to all roles without copying declarations.

### Shared financial presentation
- Owner and master report menus call the same existing report-group renderer, while report permissions and contents are unchanged. Master receipt/refund history calls the existing owner cashbook row renderer (same CSS, different scoped data and click handler). Removed separate report-entry and receipt-row visual declarations.
- Browser tests continue to enforce role isolation. Isolated report fixtures now load the actual shared navigation and report components, rather than expecting the removed master-only components.

### Общий календарь
- Удалены старые цветовые правила календаря мастера. Для всех ролей используются существующие стили владельца из `orders-workspace.css`, сохранены классы занятости, горизонтальная прокрутка мастера и назначение заказов. Проверка цвета завершённых дней теперь обращается к общему CSS. До проверки браузерами выпуск не разрешён.
