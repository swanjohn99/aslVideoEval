# Studio comment synchronization

Studio and the media worker use the same account- and role-scoped IndexedDB comment controller. Class instructions remain in Classes/Library. The existing teacher-wide, student and per-student teacher-reply BLOB boundaries and revision guards are unchanged.

Cold loads use the existing authorized collection endpoint. Warm loads compare revision metadata, including privacy and teacher-only review state, then request only changed threads (up to 50; larger changes use a full authorized snapshot). Successful saves apply the server-normalized document and acknowledged revision locally; conflicts invalidate the cached snapshot and preserve existing pending composer/media work for retry. Explicit Refresh and reconnect validate server scope. Cross-tab notifications carry only a cache key, not comment contents. Cached content remains subject to the existing offline-access policy. No D1 migration is required.

The server remains authoritative for access and visibility. Do not merge private teacher replies into the class-wide teacher BLOB.
