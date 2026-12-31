#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

case "${1:-}" in
  unit)
    mapfile -t specs < <(find tests -type f \( -name '*.cjs' -o -name '*.js' \) \
      -exec grep -lF 'node:test' {} + | sort)
    test "${#specs[@]}" -gt 0
    node --test "${specs[@]}" tests/mobile-order-form.js tests/master-notifications.js \
      tests/order-calendar-collapse.js
    ;;
  browser)
    export TEST_BROWSER="${TEST_BROWSER:-chromium}"
    case "$TEST_BROWSER" in
      chromium|webkit) ;;
      *) echo 'TEST_BROWSER must be chromium or webkit' >&2; exit 2 ;;
    esac
    export TEST_BROWSER_PATH="${TEST_BROWSER_PATH:-$(node -p 'require("playwright")[process.env.TEST_BROWSER].executablePath()')}"
    suites=(startup-schedule-browser.cjs gesture-cache-browser.cjs interactive-swipe-browser.cjs payment-swipe-browser.cjs order-update-browser.cjs whatsapp-raul-browser.cjs responsive-layout.cjs mobile-nav-stability.cjs
      module-navigation-browser.cjs reminders-browser.cjs business-settings-browser.cjs master-dense-layout.cjs unified-orders-browser.cjs
      order-reschedule-browser.cjs diagnostic-order-browser.cjs order-field-report-browser.cjs order-sources-sync-browser.cjs
      travel-surcharge-browser.cjs prospects-browser.cjs prospect-orders-browser.cjs prospect-report-browser.cjs prospect-push-browser.cjs prospects-mobile.cjs
      finance-stability-browser.cjs master-payments-browser.cjs profit-report-browser.cjs
      access-browser.cjs wallet-browser.cjs order-money-browser.cjs order-master-actions-browser.cjs raul-notifications-browser.cjs portraits-browser.cjs portrait-editor-browser.cjs
      earn-link-browser.cjs earn-requests-browser.cjs earn-statement-browser.cjs earn-time-browser.cjs
      payment-actions-browser.cjs payment-staff-browser.cjs payment-orders-browser.cjs payment-income-browser.cjs payments-browser.cjs
      pwa-shell-browser.cjs staff-invite-browser.cjs staff-management-browser.cjs companies-browser.cjs company-build-browser.cjs)
    if [[ "$TEST_BROWSER" == chromium ]]; then
      export CHROMIUM_PATH="$TEST_BROWSER_PATH"
      suites+=(calendar-date-width.cjs order-filters-mobile.cjs ui-smoke-v2.js)
    fi
    result=0
    for suite in "${suites[@]}"; do
      echo "Running $TEST_BROWSER $suite"
      if ! node "tests/$suite"; then
        echo "Failed $TEST_BROWSER $suite" >&2
        result=1
      fi
    done
    exit "$result"
    ;;
  postgres)
    bash tests/cash-payroll-reservation-local.sh
    bash tests/payroll-v3-local.sh
    bash tests/module-permissions-local.sh
    bash tests/order-summary-local.sh
    bash tests/staff-lifecycle-local.sh
    bash tests/companies-local.sh
    bash tests/company-template-local.sh
    bash tests/prospects-local.sh
    if [[ -n "${RABOTA_PAYMENT_TEMPLATE:-}" ]]; then bash tests/payments-local.sh; fi
    ;;
  *)
    echo 'Usage: bash scripts/test-crm.sh unit|browser|postgres' >&2
    exit 2
    ;;
esac
