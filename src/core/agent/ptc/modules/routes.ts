import { lazyModule, read, owned } from '../sdk/handler'

const file = lazyModule(() => import('./fs'))
export const fileMethods = Object.freeze({
  'fs.glob': read(file((m) => m.globFiles)),
  'fs.stat': read(file((m) => m.statFile)),
  'fs.grep': read(file((m) => m.grepFiles)),
  'fs.readText': read(file((m) => m.readLines)),
  'fs.readArray': read(file((m) => m.readArray)),
  'fs.importAttachment': owned(file((m) => m.importAttachment)),
  'fs.move': owned(file((m) => m.move)),
  'fs.delete': owned(file((m) => m.remove)),
  'fs.mkdir': owned(file((m) => m.mkdir)),
  'fs.write': owned(file((m) => m.writeFile)),
  'fs.writeText': owned(file((m) => m.writeFile)),
  'fs.createVideo': owned(file((m) => m.videoWriter)),
})

const clip = lazyModule(() => import('./clip'))
export const clipMethods = Object.freeze({
  'clip.get': read(clip((m) => m.readClip)),
  'clip.split': owned(clip((m) => m.splitClip)),
  'clip.remove': owned(clip((m) => m.edit)),
  'clip.move': owned(clip((m) => m.edit)),
  'clip.resize': owned(clip((m) => m.edit)),
  'clip.update': owned(clip((m) => m.edit)),
})

const track = lazyModule(() => import('./tracks'))
export const trackMethods = Object.freeze({
  'timeline.tracks': read(track((m) => m.tracks)),
  'timeline.addTrack': owned(track((m) => m.tracks)),
  'timeline.removeTrack': owned(track((m) => m.tracks)),
  'timeline.moveTrack': owned(track((m) => m.tracks)),
  'timeline.updateTrack': owned(track((m) => m.tracks)),
})

const timeline = lazyModule(() => import('./timeline'))
export const timelineMethods = Object.freeze({
  'timeline.clips': read(timeline((m) => m.queryClips)),
  'timeline.insert': owned(timeline((m) => m.insertClip)),
})

const media = lazyModule(() => import('./media'))
export const mediaMethods = Object.freeze({
  'media.readVisual': owned(media((m) => m.readFrame)),
  outputImage: owned(media((m) => m.stageImage)),
})

const effect = lazyModule(() => import('./effects'))
export const effectMethods = Object.freeze({
  'effects.compile': owned(effect((m) => m.compileEffect)),
})

const music = lazyModule(() => import('./ai/music'))
const scenes = lazyModule(() => import('./ai/scenes'))
const tracking = lazyModule(() => import('./ai/tracking'))
const segmentation = lazyModule(() => import('./ai/segmentation'))
const mediapipe = lazyModule(() => import('./ai/mediapipe'))
const segment = owned(segmentation((m) => m.segment))
const vision = owned(mediapipe((m) => m.vision))
export const analysisMethods = Object.freeze({
  'ai.detectBeats': owned(music((m) => m.detectBeats)),
  'ai.analyzeMusic': owned(music((m) => m.analyzeMusic)),
  'ai.detectScenes': owned(scenes((m) => m.detect)),
  'ai.selectSubject': owned(segmentation((m) => m.selectSubject)),
  'ai.trackSubject': owned(tracking((m) => m.trackSubject)),
  'ai.segmentPortrait': segment,
  'ai.segmentSubject': segment,
  'ai.detectFaces': vision,
  'ai.detectObjects': vision,
  'ai.faceLandmarks': vision,
  'ai.poseLandmarks': vision,
  'ai.handLandmarks': vision,
  'ai.holisticLandmarks': vision,
})
