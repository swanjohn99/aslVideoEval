// Keep identities independent of scanner settings and refactor declarations.
export const boundaries = {
  'shared/classes-data/scheduling.js': [
    'effectiveSchedule', 'validateScheduleHierarchy', 'scheduledFinalSubmission',
    'participationWindow', 'scheduleStatus', 'nextScheduleBoundary', 'refreshAssignmentCutoffs',
    'rebaseFutureSchedules', 'initializePublishedStart', 'scheduleConstraints'
  ],
  'web/class-organization.js': [
    'classStartDate', 'classFilterStatus', 'teacherGraceWarnings', 'teacherClassBoundary',
    'normalizeSort', 'nextSort', 'sortBrowserItems', 'organizerSelection', 'classEndDate',
    'relevantClassYears', 'orderClassesByEnd', 'nearestClassYear', 'organizedClasses', 'openAssignmentCount'
  ]
};

export function requireModuleCoverage(report) {
  for (const [file, names] of Object.entries(boundaries)) {
    const data = report.files.find(item => item.file === file);
    if (!data || data.all) throw Error('Missing or unloaded module: ' + file);
    for (const name of names) {
      if (!data.functions.some(fn => fn.kind === name && fn.hits > 0)) {
        throw Error('Missing function evidence: ' + file + ' ' + name);
      }
    }
  }
}
