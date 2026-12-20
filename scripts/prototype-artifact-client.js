const form=document.getElementById('unlock-form');
const error=document.getElementById('error');
const button=form.querySelector('button');
const decode=value=>Uint8Array.from(atob(value),character=>character.charCodeAt(0));
form.addEventListener('submit',async event=>{
  event.preventDefault();
  button.disabled=true;
  error.hidden=true;
  try {
    const envelope=JSON.parse(document.getElementById('encrypted-payload').textContent);
    const input=document.getElementById('passphrase');
    const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(input.value),'PBKDF2',false,['deriveKey']);
    input.value='';
    const key=await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:decode(envelope.salt),iterations:600000},material,
      {name:'AES-GCM',length:256},false,['decrypt']);
    const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(envelope.iv)},key,decode(envelope.ciphertext));
    const payload=JSON.parse(new TextDecoder().decode(plaintext));
    if (!Number.isFinite(payload.expiresAt) || payload.expiresAt<=Date.now()) throw Error('expired');
    if (!Array.isArray(payload.accounts) || payload.accounts.length!==4) throw Error('invalid');
    for (const account of payload.accounts) {
      const url=new URL(account.url);
      if (typeof account.name!=='string' || url.origin!=='https://clipresponse-prototype.michelle-boruah.workers.dev' ||
          url.pathname!=='/prototype-login' || url.search || !/^#[a-f0-9]{64}$/.test(url.hash)) throw Error('invalid');
    }
    const links=document.createDocumentFragment();
    for (const account of payload.accounts) {
      const item=document.getElementById('account-template').content.cloneNode(true);
      const link=item.querySelector('a');
      link.textContent='Sign in as '+account.name;
      link.href=account.url;
      links.append(item);
    }
    document.getElementById('accounts').replaceChildren(links);
    document.getElementById('expiry').textContent='Links expire: '+new Date(payload.expiresAt).toLocaleString();
    form.hidden=true;
    document.getElementById('unlocked').hidden=false;
    document.querySelector('#accounts a').focus();
  } catch (failure) {
    error.textContent=failure.message==='expired'?'These links have expired. Run the GitHub workflow again.':'Could not unlock this file. Check the passphrase or download a fresh artifact.';
    error.hidden=false;
  } finally { button.disabled=false; }
});
