export interface UploadPolicyData {
  upload_host: string
  upload_dir: string
  oss_access_key_id: string
  signature: string
  policy: string
  x_oss_object_acl: string
  x_oss_forbid_overwrite: string
  key: string
  object_ref: string
}

export class CfBailianTempFileUploader {
  static async uploadBlobToOss(
    blob: Blob,
    policyData: UploadPolicyData,
    onProgress?: (progress: number) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    signal?.throwIfAborted()
    // OSS policy 字段必须原样提交；使用 XHR 而不是 fetch 是为了汇报上传进度。
    const formData = new FormData()
    formData.append('OSSAccessKeyId', policyData.oss_access_key_id)
    formData.append('policy', policyData.policy)
    formData.append('Signature', policyData.signature)
    formData.append('key', policyData.key)
    formData.append('x-oss-object-acl', policyData.x_oss_object_acl)
    formData.append('x-oss-forbid-overwrite', policyData.x_oss_forbid_overwrite)
    formData.append('file', blob)

    const xhr = await new Promise<XMLHttpRequest>((resolve, reject) => {
      const upload = new XMLHttpRequest()
      const abort = () => upload.abort()
      signal?.addEventListener('abort', abort, { once: true })
      const finish = () => signal?.removeEventListener('abort', abort)
      upload.open('POST', policyData.upload_host)
      upload.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100))
      }
      upload.onload = () => {
        finish()
        resolve(upload)
      }
      upload.onerror = () => {
        finish()
        reject(new Error(`临时文件 OSS 直传失败: HTTP ${upload.status}`))
      }
      upload.onabort = () => {
        finish()
        reject(new DOMException('上传已取消', 'AbortError'))
      }
      if (signal?.aborted) {
        finish()
        reject(new DOMException('上传已取消', 'AbortError'))
        return
      }
      upload.send(formData)
    })
    if (xhr.status < 200 || xhr.status >= 300) {
      throw new Error(`临时文件 OSS 直传失败: HTTP ${xhr.status} ${xhr.responseText}`)
    }
    return policyData.object_ref
  }
}
