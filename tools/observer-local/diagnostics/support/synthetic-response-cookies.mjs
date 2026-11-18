// Any cookie mutation, including deletion or a different cookie name, matters
// to this synthetic scenario. Failure to inspect headers is not a clean result.
export function containsSetCookie(headers){
 if(!headers||typeof headers.getSetCookie!=='function'||typeof headers.get!=='function')throw Error('COOKIE_OBSERVATION_UNAVAILABLE');
 const values=headers.getSetCookie();
 if(!Array.isArray(values)||values.some(value=>typeof value!=='string'))throw Error('COOKIE_OBSERVATION_UNAVAILABLE');
 const combined=headers.get('set-cookie');
 if((combined!==null&&typeof combined!=='string')||((combined!==null)!==(values.length>0)))throw Error('COOKIE_OBSERVATION_UNAVAILABLE');
 return values.length>0;
}
