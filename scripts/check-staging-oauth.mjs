const credentials = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
  'MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'];

for (const name of credentials) {
  console.log(`${name}: ${process.env[name] ? 'present' : 'absent'}`);
}

if (process.env.MICROSOFT_CLIENT_ID && !process.env.MICROSOFT_CLIENT_SECRET) {
  console.error('::error::Staging MICROSOFT_CLIENT_ID is configured, but GitHub Actions did not supply MICROSOFT_CLIENT_SECRET. Check secret delivery for the staging environment. No credentials were changed.');
  process.exitCode = 1;
}
