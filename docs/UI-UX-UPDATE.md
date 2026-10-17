# Navigation and CTA update — 2026-09-14

The workspace shell now lives in the persistent root layout so route changes retain the sidebar DOM and its state. Language initialization sits inside the same Suspense boundary to avoid saved-language hydration mismatches.

Desktop expansion uses a CSS width transition with stable menu rows and permanently mounted labels. Pointer and keyboard focus are reconciled together; a 120 ms close delay absorbs incidental pointer exits. Reduced motion disables transitions. The outer rail clips horizontal overflow without becoming a programmatically scrollable container; the inner content retains vertical scrolling.

All seven navigation modules have distinct icons. Reviews uses ClipboardCheck and Governance uses Waypoints. Shared buttons have primary/secondary hierarchy, hover, active, focus-visible and disabled states. Mobile action buttons have at least 44 px touch targets. Create Task is shown on overview and task pages; projects, governance and settings retain their relevant actions.

Primary text contrast (sRGB calculation): light default 4.96:1, light hover 6.25:1, dark default 8.06:1, dark hover 9.43:1.

Validation: 17 browser regression tests passed, including Google approval UI, workstreams, Gantt, language, desktop/mobile navigation and contextual actions. No hydration errors appeared in the final full-suite log (.data/ui-ux-tests.log). This is local demo validation; live Google OAuth was not exercised.

After the Chrome visual check exposed horizontal auto-scrolling in a clipped collapsed rail, the overflow correction passed four focused navigation/CTA regression tests (.data/ui-ux-final-tests.log). The final production build passed compilation and TypeScript. Chrome verification covered Projects and Governance navigation, collapsed icon visibility, keyboard expansion, and light/dark CTA hierarchy. Original light preference was restored. Local app restarted as PID 34348; /api/health reports ok=true, mode=demo. Animation behavior was verified in the tested Chromium environment, not across all hardware or browser engines.
