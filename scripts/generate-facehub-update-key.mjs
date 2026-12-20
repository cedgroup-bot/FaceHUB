import { generateKeyPairSync } from "node:crypto";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicDer = publicKey.export({ format: "der", type: "spki" });
const privateDer = privateKey.export({ format: "der", type: "pkcs8" });
// Ed25519 SPKI has a 12-byte ASN.1 prefix followed by the 32-byte raw public key.
const publicRaw = publicDer.subarray(publicDer.length - 32);

console.log("FACEHUB_UPDATE_PUBLIC_KEY_B64=" + publicRaw.toString("base64"));
console.log("FACEHUB_RELEASE_PRIVATE_KEY_PKCS8_B64=" + privateDer.toString("base64"));
console.error("IMPORTANT: keep the private key offline and backed up securely. Never commit it or put it in the APK.");
