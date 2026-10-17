# Visual Simplification & UI Polish

Approved scope: user specification in the 18 September 2026 conversation. Baseline: `61f4880` (accessibility/mobile hardening already deployed). This is a separate, reversible visual release.

## Contract

- Ordinary cards/panels are contained by a subtle border, not a diffuse drop shadow. Dialogs, menus, popovers and drawers share one floating elevation.
- Remove decorative login top border, KPI summary pseudo-element accents and redundant KPI kicker copy. Keep selected navigation indicators, status/error meaning, labels, legends and native focus behavior.
- Flatten ordinary nested KPI evaluation/form/detail groups and Planning task containers using dividers and indentation. Independent task/request entities and recovery/error/confirmation groups are exceptions, not blanket style targets.
- Preserve Noto Sans Thai and current typography/motion/color tokens. Add only shared elevation, section/group/field spacing and table-cell spacing tokens.
- Keep table scroll regions labelled and keyboard focusable. Add space inside cells rather than widening scroll containers. Preserve 44px interactive controls and FTE container queries.
- No auth/domain/API/database/calculation/permission changes. No production data edits. The independently reported valid Google-login failure is not fixed or proven resolved by this release.

## Implementation boundaries

Reuse `public/design-tokens.css`, Workspace styles, Planning CSS, and Smart KPI base/theme styles. Only redundant non-functional heading labels are removed from KPI HTML. Keep all action handlers, IDs, fieldset/legend semantics, persistence and iframe messaging unchanged. Do not add libraries or redesign the sidebar.

## Verification and release gates

1. RED source contracts plus rendered regressions before production CSS edits.
2. GREEN contained/floating elevation, pseudo-element removal, flat form groups and Planning roll-up/footer checks.
3. Render Login, Dashboard, My tasks, Team tasks, Projects/Templates, FTE, Settings and KPI at 1536x695, 1280x720, 768x1024, 390x844 and 320x800; TH/EN and light/dark. Audit KPI modal and preserve keyboard close/focus, table scroll and reduced motion.
4. Batched desktop/mobile screenshots and one confirmation pass. Use rendered contrast checks and axe serious/critical results; static warnings alone do not justify palette changes. Record uncovered or inaccessible states honestly.
5. Run Impeccable on changed UI once, classify any remaining findings by exact selector/rule with evidence rather than blanket ignores. Semantic fieldsets and deliberate scroll regions are not automatically defects.
6. Full unit, typecheck, fresh production build, full native Next Playwright, existing KPI contracts and final diff review. No reduced assertions to obtain green.
7. Commit scoped files, deploy a separate release to the existing Vercel project, verify canonical health and exact deployed styles without writing production data. Roll back application release only if needed; no schema rollback is involved.
8. Checkpoint each milestone under the existing visual durable goal. Reuse its single hourly Native ChatGPT watchdog, then cancel/disable and record the exact receipt before `finish_goal` and terminal verification.

## Detector disposition and measured verification

The scoped Impeccable pass completed with exit 0 (task `55bc7a57-2219-4ba4-b02e-2a176b0a3236`). Its output no longer includes side-tab, redundant-kicker, nested-card, thin-border/wide-shadow, or decorative rounded-card accent findings. This is **not** a zero-warning result.

The detector explicitly reports that the root-relative `/design-tokens.css` link cannot be resolved from the integration directory and that custom-property/color rules will be incomplete. Remaining findings are retained as follows; no ignore rules or palettes were changed to hide them.

| Remaining static finding | Disposition and evidence requirement |
| --- | --- |
| KPI low-contrast reports using old literal light-theme colors | Keep as unresolved static-analysis coverage. Native iframe axe checks and computed theme styles are the acceptance evidence for the actually rendered routes; a passing scan is not a blanket certification of hidden states. |
| `table-responsive` cramped wrapper | Actual wrapper has no border or padding; spacing is inside header/data cells. Tests check zero side borders, at least 8px cell block padding, labelled keyboard scrolling and no page overflow. |
| KPI fieldsets, evaluation context/workflow cramped groups | Preserve semantic fieldset/legend structure and single top divider. Tests require at least 16px block padding, no side borders, 16px separation between consecutive basic-information rows, flat elevation and form containment. |
| Hidden legacy admin picker/table reports | Source aligned with the same flat groups and cell spacing. Live hidden admin state is not enabled or claimed visually tested; preserve existing permissions. |

Three regression-driven corrections are included: ordinary login elevation/stripe removal; adaptive rating-option columns after a real 24px form overflow; and 16px form-row spacing after a measured zero-gap failure. Overflow assertions were retained, not replaced with clipping. Browser measurements wait for fonts/modal animation completion.

## Final pre-release evidence

- Full unit suite: **267/267**, task `02d7244d-86fe-46c7-b27c-a3e69b4844b5`, exit 0.
- Typecheck and production build of the final product source: task `a863f52c-9edc-45a2-a2fc-95b71421cac0`, exit 0.
- Complete native Next Playwright suite: **102/102**, task `32b64605-254c-4a34-8728-192798534188`, exit 0 on 18 September 2026, 15:06:58 UTC. Includes 20 viewport/language/theme combinations, Planning hierarchy regression, existing desktop/mobile axe routes, KPI CRUD/recovery, FTE workflows, keyboard/focus, and reduced motion.
- The first full run exposed a test-order error: the newly added role-based table measurement ran after the modal intentionally made the background inert. The same strict measurements now run before opening the modal, and tests additionally assert inert/aria-hidden activation and post-close restoration. No product logic or assertion thresholds were weakened. Isolated confirmation passed 4/4 before the full rerun.
- Direct screenshot inspection of 1280x720 EN/light and 320x800 TH/dark confirms readable KPI fields, contained/sticky modal actions and proper form-row separation. Dashboard, Projects and FTE representative captures preserve selected navigation and table hierarchy; no diffuse ordinary-card elevation remains.
- Native verification uses local demo data. These results do **not** establish successful valid-account Google sign-in in production, and do not cover hidden legacy administration states. The production release still requires exact deployment/alias and read-only public-surface smoke evidence, recorded in the durable goal.

## Deferred work

No new workflow, approval inbox, KPI redesign, theme palette replacement or automatic resolution of the unrelated login incident. Hidden legacy KPI user administration must not be enabled just for screenshots; inspect its source and existing tests without changing permissions.
