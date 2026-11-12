// AWS SES v2 SendEmail using AWS Signature Version 4; no AWS SDK required in Workers.
import {HttpError} from './lms.js';
const te=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
const sha=async input=>hex(await crypto.subtle.digest('SHA-256',typeof input==='string'?te.encode(input):input));
async function sign(key, message) {
  const k=await crypto.subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC',k,te.encode(message)));
}
export async function sendMagicEmail(env,email,url) {
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY || !env.AWS_SES_REGION || !env.SES_FROM_EMAIL)
    throw new HttpError('Email sign-in is not configured.',503);
  const region=env.AWS_SES_REGION;
  if (!/^[a-z]{2}-[a-z]+-\d$/.test(region)) throw new HttpError('Invalid SES region.',503);
  const host=`email.${region}.amazonaws.com`, endpoint=`https://${host}/v2/email/outbound-emails`;
  const body=JSON.stringify({FromEmailAddress:env.SES_FROM_EMAIL,Destination:{ToAddresses:[email]},
    Content:{Simple:{Subject:{Data:'Your ClipResponse sign-in link',Charset:'UTF-8'},
      Body:{Text:{Data:`Sign in to ClipResponse:\n\n${url}\n\nThis link expires in 10 minutes and works only once. If you did not request it, ignore this email.`,Charset:'UTF-8'}}}}});
  const now=new Date(),amz=now.toISOString().replace(/[:-]|\.\d{3}/g,''),day=amz.slice(0,8);
  const canonicalHeaders=`content-type:application/json\nhost:${host}\nx-amz-date:${amz}\n`;
  const headers=new Headers({'Content-Type':'application/json','X-Amz-Date':amz});
  let names='content-type;host;x-amz-date';
  if(env.AWS_SESSION_TOKEN){headers.set('X-Amz-Security-Token',env.AWS_SESSION_TOKEN);names+=';x-amz-security-token';}
  const allHeaders=canonicalHeaders+(env.AWS_SESSION_TOKEN?`x-amz-security-token:${env.AWS_SESSION_TOKEN}\n`:'');
  const scope=`${day}/${region}/ses/aws4_request`;
  const canonical=`POST\n/v2/email/outbound-emails\n\n${allHeaders}\n${names}\n${await sha(body)}`;
  const stringToSign=`AWS4-HMAC-SHA256\n${amz}\n${scope}\n${await sha(canonical)}`;
  let key=await sign(te.encode('AWS4'+env.AWS_SECRET_ACCESS_KEY),day);
  key=await sign(key,region);key=await sign(key,'ses');key=await sign(key,'aws4_request');
  const signature=hex(await sign(key,stringToSign));
  headers.set('Authorization',`AWS4-HMAC-SHA256 Credential=${env.AWS_ACCESS_KEY_ID}/${scope}, SignedHeaders=${names}, Signature=${signature}`);
  let response;
  try{response=await fetch(endpoint,{method:'POST',headers,body,redirect:'manual'});}
  catch{throw new HttpError('Unable to send sign-in email.',502);}
  if(!response.ok){console.error('SES send failed',response.status,(await response.text()).slice(0,500));throw new HttpError('Unable to send sign-in email.',502);}
}
