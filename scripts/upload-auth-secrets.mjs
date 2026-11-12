import {spawnSync} from 'node:child_process';
// Actions secrets never enter the checked-in configuration or the browser bundle.
for (const name of ['MICROSOFT_CLIENT_SECRET','AWS_ACCESS_KEY_ID','AWS_SECRET_ACCESS_KEY']) {
  const value=process.env[name];
  if (!value) continue; // Providers can be enabled independently.
  const result=spawnSync('npx',['wrangler','secret','put',name,'--config','.wrangler.deploy.jsonc'],{
    input:value,encoding:'utf8',stdio:['pipe','inherit','inherit'],
    env:process.env,timeout:120000,
  });
  if(result.error) throw result.error;
  if(result.status!==0) throw new Error('Could not upload Worker secret '+name);
}
