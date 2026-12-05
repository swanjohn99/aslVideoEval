// These authenticated HTML routes cannot be fetched by the public release verifier.
// Verify their actual bound asset bytes via the Worker release endpoint instead.
export const PROTECTED_RELEASE_ASSETS=Object.freeze(['/library.html','/welcome.html','/grant.html','/class-invitation.html','/classes2.html']);
