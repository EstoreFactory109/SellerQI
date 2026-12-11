// Usage: npm run esf:keys
// Makes a new RS256 key pair for signing service (and, later, login) tokens and prints the .env lines. Nothing is written to disk.
// Rotating: move the old JWT_SIGNING_KID + public key into JWT_PREVIOUS_PUBLIC_KEYS, set the new pair, and remove the old entry
// once its tokens have expired (a day is plenty).
const { createPublicKey, generateKeyPairSync, randomBytes } = require('crypto');
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const publicPem = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
const kid = `esf-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`;
const b64 = (value) => Buffer.from(value).toString('base64');
console.log('# Put these in the server .env (and in the worker process env). Keep JWT_SIGNING_KEY secret.');
console.log(`JWT_SIGNING_KID=${kid}`);
console.log(`JWT_SIGNING_KEY=${b64(privatePem)}`);
console.log('');
console.log('# Public key for this kid, for JWT_PREVIOUS_PUBLIC_KEYS when you later rotate to a new key:');
console.log(`# ${kid}=${b64(publicPem)}`);
