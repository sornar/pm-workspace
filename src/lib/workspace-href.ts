// Only same-origin absolute paths are valid destinations for workspace results.
export function isWorkspaceHref(value:unknown):value is string{
 if(typeof value!=='string'||!value.startsWith('/')||value.startsWith('//'))return false;
 for(const character of value){const code=character.charCodeAt(0);if(character==='\\'||code<=32||code===127)return false;}
 try{return new URL(value,'https://workspace.invalid').origin==='https://workspace.invalid';}catch{return false;}
}
