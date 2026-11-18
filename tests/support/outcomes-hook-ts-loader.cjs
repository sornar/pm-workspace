const ts=require('typescript');
module.exports=function(source){
 const result=ts.transpileModule(source,{fileName:this.resourcePath,compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX,sourceMap:false}});
 return result.outputText;
};
