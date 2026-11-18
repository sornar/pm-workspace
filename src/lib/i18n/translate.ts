export function translateText(source:string|undefined,language:'th'|'en',dictionary:Record<string,string>,values:Record<string,unknown>={}):string{
 if(!source)return '';
 const key=source.trim();let translated=language==='en'?(dictionary[key]??key):key;
 if(language==='en'&&!dictionary[key]){
  const coded=/^([A-Z_]+): (.+)$/s.exec(key);
  const required=/^กรุณาระบุ(.+)$/.exec(key);
  const invalid=/^(.+)ไม่ถูกต้องหรือยาวเกิน (\d+) ตัวอักษร$/.exec(key);
  if(coded)translated=`${coded[1]}: ${translateText(coded[2],language,dictionary)}`;
  else if(required)translated=`Please provide ${dictionary[required[1]]??required[1]}`;
  else if(invalid)translated=`Invalid ${dictionary[invalid[1]]??invalid[1]}; maximum ${invalid[2]} characters`;
 }
 const result=translated.replace(/\{(\w+)\}/g,(match,key)=>Object.hasOwn(values,key)?String(values[key]):match);
 return (source.match(/^\s*/)?.[0]??'')+result+(source.match(/\s*$/)?.[0]??'');
}
