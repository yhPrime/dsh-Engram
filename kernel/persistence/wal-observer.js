/**
 * Small, read-only observer for the logical size of one SQLite WAL. The
 * writer actor uses it only after a committed write to decide whether the
 * automatic PASSIVE checkpoint soft threshold is due. It never writes, never
 * checkpoints and never changes SQLite settings. The WAL format used here is
 * the documented SQLite file format: a 32-byte header followed by frames whose
 * first 24 bytes are the frame header carrying the WAL salts. Frames left
 * over from an older WAL generation carry different salts and are ignored.
 */
import fs from 'node:fs'

const WAL_HEADER_BYTES = 32
const FRAME_HEADER_BYTES = 24
const MAGICS = new Set([0x377f0682, 0x377f0683])

function emptyUsage(fileBytes) {
  return { frames: 0, bytes: 0, fileBytes: fileBytes || 0, pageSize: null, frameSize: null }
}

export function createWalObserver(walPath) {
  let state = null
  return {
    invalidate() { state = null },
    observe() {
      let fd = null
      try {
        fd = fs.openSync(walPath, 'r')
        const stat = fs.fstatSync(fd)
        if (stat.size < WAL_HEADER_BYTES) { state = null; return emptyUsage(stat.size) }
        const header = Buffer.allocUnsafe(WAL_HEADER_BYTES)
        if (fs.readSync(fd, header, 0, WAL_HEADER_BYTES, 0) !== WAL_HEADER_BYTES) { state = null; return emptyUsage(stat.size) }
        const magic = header.readUInt32BE(0)
        if (!MAGICS.has(magic)) { state = null; return emptyUsage(stat.size) }
        let pageSize = header.readUInt32BE(8)
        if (pageSize === 1) pageSize = 65536
        if (!Number.isInteger(pageSize) || pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) {
          state = null; return emptyUsage(stat.size)
        }
        const frameSize = FRAME_HEADER_BYTES + pageSize
        const salt1 = header.readUInt32BE(16)
        const salt2 = header.readUInt32BE(20)
        const checkpointSeq = header.readUInt32BE(12)
        // SQLite resumes the WAL from frame 1 with new salts after a complete
        // checkpoint. Until that next write the old frames remain readable in
        // the file, so file size alone is not a measure of un-checkpointed work.
        const sameGeneration = state !== null && state.salt1 === salt1 && state.salt2 === salt2 &&
          state.checkpointSeq === checkpointSeq && state.pageSize === pageSize && state.frameSize === frameSize &&
          stat.size >= state.scannedBytes
        let frames = sameGeneration ? state.frames : 0
        let offset = sameGeneration ? state.scannedBytes : WAL_HEADER_BYTES
        const frameHeader = Buffer.allocUnsafe(FRAME_HEADER_BYTES)
        while (offset + frameSize <= stat.size) {
          if (fs.readSync(fd, frameHeader, 0, FRAME_HEADER_BYTES, offset) !== FRAME_HEADER_BYTES) break
          if (frameHeader.readUInt32BE(8) !== salt1 || frameHeader.readUInt32BE(12) !== salt2) break
          frames++
          offset += frameSize
        }
        state = { salt1, salt2, checkpointSeq, pageSize, frameSize, frames, scannedBytes: offset, fileBytes: stat.size }
        return { frames, bytes: frames > 0 ? WAL_HEADER_BYTES + frames * frameSize : 0, fileBytes: stat.size, pageSize, frameSize }
      } catch (error) {
        if (error && error.code === 'ENOENT') { state = null; return emptyUsage(0) }
        throw error
      } finally { if (fd !== null) { try { fs.closeSync(fd) } catch { /* ignore */ } } }
    },
  }
}
