import {commentPreview} from '../shared/classes-data/comment-rich-text.js';

// Convert the parent's authorized instruction comments before mounting the shell.
// The list carries display text and comment identity, not media URLs or submissions.
export function authoringInstructionRows(items) {
  return items.map((item,index) => ({
    id:item.id,
    label:`${item.asset_id ? 'Video' : 'Text'} instruction ${index + 1}`,
    preview:commentPreview(item)
  }));
}
