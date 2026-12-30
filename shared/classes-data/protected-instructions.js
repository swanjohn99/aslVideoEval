// Protected instructional content snapshot for linked assignment split detection.
// Uses canonical published instruction Comments and timedInstruction Annotations only.
import {canonicalJson} from './contracts.js';
import {projectAnnotationForStudent} from './studio-records.js';

const array = value => Array.isArray(value) ? value : [];
const ordered = values => values.map(canonicalJson).sort();
const pick = (value, fields) => Object.fromEntries(fields.filter(k => value?.[k] != null).map(k => [k, value[k]]));

function rich(nodes) {
  return array(nodes).map(n => ({
    ...pick(n, ['type', 'text', 'id', 'name', 'href']),
    ...(n.children ? {children: rich(n.children)} : {})
  }));
}

function normalizedVideos(videos) {
  return array(videos).map(v => ({
    ...pick(v, ['instanceId', 'assetId', 'title', 'caption', 'durationMs']),
    ...(v.trim ? {trim: pick(v.trim, ['startMs', 'endMs'])} : {})
  }));
}

export function instructionSnapshot(item) {
  const comments = array(item?.comments)
    .filter(c => c && c.purpose === 'instruction' && c.status === 'published')
    .map(c => ({
      id: c.id,
      purpose: c.purpose,
      richText: rich(c.content?.richText),
      videos: normalizedVideos(c.content?.videos)
    }));

  const annotations = array(item?.annotations)
    .map(projectAnnotationForStudent)
    .filter(a => a && (a.purpose === 'timedInstruction' || a.purpose === 'quizQuestion'))
    .map(a => ({
      id: a.id,
      purpose: a.purpose,
      videoInstanceId: a.videoInstanceId,
      timestampMs: a.timestampMs,
      ...(a.endTimestampMs != null ? {endTimestampMs: a.endTimestampMs} : {}),
      ...(a.label !== undefined ? {label: a.label} : {}),
      // Standalone quiz answer-key edits (correctOptionId) are excluded per business-rules.md
      // because projectAnnotationForStudent strips correctOptionId.
      ...(a.question ? {question: a.question} : {}),
      richText: rich(a.content?.richText),
      videos: normalizedVideos(a.content?.videos)
    }));

  return {
    type: 'assignment',
    ...(comments.length ? {comments: ordered(comments)} : {}),
    ...(annotations.length ? {annotations: ordered(annotations)} : {})
  };
}

export function protectedContentChanged(before, after) {
  const collect = node => {
    if (!node) return [];
    const type = node.library_type || node.type;
    if (type === 'assignment') return [{slot: node.slot_id || node.id || '', snapshot: instructionSnapshot(node)}];
    return array(node.units || node.items).flatMap(collect);
  };
  return canonicalJson(ordered(collect(before))) !== canonicalJson(ordered(collect(after)));
}
