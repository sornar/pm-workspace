/** A missing or malformed maintenance document must never open a write path. */
export function maintenanceWriteAllowed(value:unknown,authenticationOnly=false):boolean {
 if(!value||typeof value!=='object'||Array.isArray(value)||!Object.hasOwn(value,'readOnly'))return false;
 const readOnly=(value as Record<string,unknown>).readOnly;
 return readOnly===false||(readOnly===true&&authenticationOnly===true);
}
