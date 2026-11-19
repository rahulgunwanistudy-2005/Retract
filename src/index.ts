/** Forge function handlers (referenced from manifest.yml as index.<name>). */
export { handler as resolver } from './forge/resolvers';
export { onJob } from './forge/consumer';
export { onPageEvent, onCommentEvent, onLifecycle, dailyMaintenance, hourlyMaintenance } from './forge/triggers';
export { checkClaim, listRetractions, getExposures, explainRetraction, stageCorrection } from './forge/actions';
