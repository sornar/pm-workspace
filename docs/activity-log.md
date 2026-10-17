# Activity Log

Open **Activity log / ประวัติกิจกรรม** in the sidebar, or visit `/activity`.

- Newest changes appear first, with actor, action, saved description, related item and Thailand timestamp.
- Search by description, person, action, item name or item ID. Filter by actor, action and the last 24 hours, 7 days or 30 days.
- Results load 50 at a time. Use **Show more** for older matching entries, and the existing **Refresh** button to fetch new activity.
- Select a related task to open its existing detail drawer.

The page is read-only and uses authenticated `/api/activity` with server-side filtering and pagination (maximum 100 rows per request). `/api/data` contains only the latest 100 visible events. Neither endpoint exposes request hashes, internal change payloads, Google subject IDs, or hidden signup records. Login-success events remain excluded. KPI audit timestamps use Asia/Bangkok in both languages.

Production stores current PM state in relational PostgreSQL tables and keeps immutable audit events, request metadata and durable receipts server-side. `/api/data` intentionally returns only the latest visible activity subset while `/api/activity` pages through the retained audit history. Retrying an uncertain command must reuse its original request ID so the saved receipt can reconcile the outcome. The legacy Google Sheet is not an Activity Log replica or runtime source. See [ARCHITECTURE.md](ARCHITECTURE.md).
