import { z } from 'zod'
import { ErrorCode, isId } from '@shared/contracts'
import { fail, result } from '../storage/errors'
import { WorkspaceError } from '../workspace'

export const id = z.string().refine(isId)
export const positive = z.int().positive()
export const runRef = { runId: id, generation: positive }
export const rootRef = { chatId: id, workspaceId: id, expectedBindingRev: positive }
export const diffRef = z.strictObject({ ...runRef, chatId: id, diffId: id, expectedRev: positive, expectedBindingRev: positive })

export interface EngineWindow {
  live(): boolean
  visible(chatId: string): boolean
  gesture(): boolean
  epoch: string
}

export function service<T>(action: () => T | Promise<T>) {
  return result(async () => {
    try { return await action() }
    catch (error) {
      if (error instanceof WorkspaceError) {
        fail(error.code, error.code === ErrorCode.PUBLICATION_UNCERTAIN
          ? '改动待核实，已暂停目录任务。' : '无法确认目录、文件或操作授权。')
      }
      throw error
    }
  })
}
