import {validAttachmentNode} from '../shared/classes-data/rich-text-attachment.js';
// Shared validation for safe structured library descriptions.
export const validateLibraryDescription = (value, invalid) => {
  if (!Array.isArray(value)) throw invalid('Invalid rich-text description.');
  const payload=JSON.stringify(value);
  if (payload.length>300000) throw invalid('Description is too large.');
  let nodes=0,images=0,hasContent=false;
  const allowed=new Set(['p','strong','em','u','ul','ol','li']);
  const validate=(list,depth=0)=>{
    if(depth>12)throw invalid('Description nesting is too deep.');
    for(const node of list) {
      if(++nodes>3000 || !node || typeof node!=='object' || Array.isArray(node))
        throw invalid('Invalid description content.');
      if(node.type==='text') {
        if(typeof node.text!=='string'||node.text.length>10000)
          throw invalid('Invalid description text.');
        if(node.text.trim())hasContent=true;
      } else if(node.type==='img') {
        if(++images>6 || typeof node.src!=='string'||node.src.length>100000 ||
          !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/.test(node.src))
          throw invalid('Use up to six compressed inline JPEG images.');
        hasContent=true;
      } else if(node.type==='attachment') {
        if(!validAttachmentNode(node))throw invalid('Invalid attachment reference.');
        hasContent=true;
      } else if(node.type==='br') {
        if(node.children!==undefined)throw invalid('Invalid line break.');
      } else if(allowed.has(node.type)) {
        if(!Array.isArray(node.children))throw invalid('Invalid description children.');
        validate(node.children,depth+1);
      } else throw invalid('Unsupported description formatting.');
    }
  };
  validate(value);
  return {json:payload,hasContent};
};
