import type { Authorize } from '../../ptc/shared/protocol'

const methods = [
  ['ai.detectFaces', '人脸框'],
  ['ai.detectObjects', '物体框'],
  ['ai.faceLandmarks', '面部点位和表情系数'],
  ['ai.poseLandmarks', '身体关节'],
  ['ai.handLandmarks', '手部点位'],
  ['ai.holisticLandmarks', '单人多部位联动'],
] as const

export function visionHint(allow: Authorize) {
  const visible = methods
    .filter(([name]) => allow(name))
    .map(([name, label]) => label + '用 ' + name)
  return visible.length
    ? visible.join('，') +
        '。传图像得数组，传视频路径按源帧迭代 {frame,items}。先抽样核对缺失和身份，避免把整段网格发给模型。'
    : ''
}
