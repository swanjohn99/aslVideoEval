-- At cutover only Library2 response entries have l2- IDs. Use normal
-- DELETE triggers to remove the old references and invalidate manifests.
DELETE FROM library_blobs
 WHERE library_type = 'response'
   AND substr(entry_id, 1, 3) <> 'l2-';
