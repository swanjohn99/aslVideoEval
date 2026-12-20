import {readFile} from 'node:fs/promises';

export async function renderLoginArtifact(payload, passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 20)
    throw Error('Configure a private artifact passphrase of at least 20 characters.');
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(passphrase),'PBKDF2',false,['deriveKey']);
  const key=await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:600000},material,
    {name:'AES-GCM',length:256},false,['encrypt']);
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(JSON.stringify(payload)));
  const encode=value=>Buffer.from(value).toString('base64');
  const envelope=JSON.stringify({salt:encode(salt),iv:encode(iv),ciphertext:encode(ciphertext)});
  const template=await readFile(new URL('./templates/prototype-logins.html',import.meta.url),'utf8');
  const client=await readFile(new URL('./prototype-artifact-client.js',import.meta.url),'utf8');
  return template.replace('ENCRYPTED_PAYLOAD',()=>envelope).replace('/* ARTIFACT_CLIENT */',()=>client);
}
