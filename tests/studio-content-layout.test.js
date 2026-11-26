import test from 'node:test';
import assert from 'node:assert/strict';
import {placeContentPanel, renderVideoTextContent} from '../web/teaching-description.js';

function fixture() {
  const parent = {children: [], append(node) {
    this.children = this.children.filter(child => child !== node);
    this.children.push(node);
    node.parentElement = this;
  }};
  const node = () => ({hidden: false, textContent: '', replaceChildren() {this.textContent = '';}});
  return {parent, video: node(), controls: node(), textSection: node()};
}

test('video and controls precede description without replacing the player', () => {
  const {parent, video, controls, textSection} = fixture();
  parent.append(textSection); parent.append(video); parent.append(controls);
  assert.deepEqual(renderVideoTextContent(parent, {
    videoNodes: [video, controls], hasVideo: true, textSection, fallback: 'Lesson text'
  }), {hasVideo: true, hasText: true});
  assert.deepEqual(parent.children, [video, controls, textSection]);
  assert.equal(textSection.textContent, 'Lesson text');
  assert.ok(parent.children.every(node => !node.hidden));
});

test('text-only lesson hides the complete video area; video-only hides the text', () => {
  const {parent, video, controls, textSection} = fixture();
  parent.append(video); parent.append(controls); parent.append(textSection);
  const base = {videoNodes: [video, controls], textSection};
  renderVideoTextContent(parent, {...base, fallback: 'Read this'});
  assert.equal(video.hidden, true);
  assert.equal(controls.hidden, true);
  assert.equal(textSection.hidden, false);
  renderVideoTextContent(parent, {...base, hasVideo: true, nodes: [{type:'p',children:[{type:'br'}]}]});
  assert.equal(video.hidden, false);
  assert.equal(controls.hidden, false);
  assert.equal(textSection.hidden, true);
  assert.equal(textSection.textContent, '');
});

test('empty new assignment descriptions are not inserted', () => {
  const {parent, textSection} = fixture();
  assert.deepEqual(renderVideoTextContent(parent, {textSection, fallback:'  '}), {hasVideo:false,hasText:false});
  assert.deepEqual(parent.children, []);
});

test('quiz panel mounts as an opaque unit ahead of text without altering internals', () => {
  const {parent, textSection} = fixture();
  const video = {hidden: false}, gatedQuestion = {hidden: true};
  const quiz = {hidden: false, children: [video, gatedQuestion]};
  renderVideoTextContent(parent, {videoNodes: [quiz], hasVideo: true, textSection, fallback: 'Quiz instructions'});
  assert.deepEqual(parent.children, [quiz, textSection]);
  assert.deepEqual(quiz.children, [video, gatedQuestion]);
  assert.equal(gatedQuestion.hidden, true);
});

test('existing timed split slot is never reparented and owns its visibility', () => {
  const {parent, textSection} = fixture();
  const teacherPane = {hidden: true}, studentPane = {hidden: false};
  const splitShell = {hidden: false, children: [teacherPane, studentPane]};
  const transport = {hidden: true};
  parent.append(splitShell); parent.append(transport);
  placeContentPanel(parent, {nodes: [splitShell, transport], manageVisibility: false});
  renderVideoTextContent(parent, {videoNodes:[splitShell, transport], hasVideo:true, manageVideoVisibility:false, textSection, fallback:'Timed instructions'});
  assert.deepEqual(parent.children, [splitShell, transport, textSection]);
  assert.equal(transport.hidden, true);
  assert.equal(teacherPane.hidden, true);
  assert.equal(studentPane.hidden, false);
});
