import type { ContextPack, EndpointHealth, ExecutionSummary, Id, Ms, Rev, RunState, Session } from './domain'
import type { ErrorCode, Result } from './ipc'

// contracts.md v1.1 §5
type Terminal = "succeeded"|"failed"|"cancelled"
type Envelope = {v:1; chatId:Id; eventSeq:number; at:Ms}
type RunRef = {runId:Id; generation:number; sourceSeq:number}
type Update =
  | {kind:"run.state"; payload:{replyId:Id; state:Exclude<RunState,Terminal>; error:ErrorCode|null}}
  | {kind:"reply.delta"; payload:{replyId:Id; pos:number; append:string; rev:Rev}}
  | {kind:"run.finished"; payload:{replyId:Id; state:Terminal; rev:Rev;
       error:ErrorCode|null; outputVersionId:Id|null}}
export type RunEvent = Envelope & (
  | {runId:null; generation:null; sourceSeq:null; kind:"chat.changed";
     payload:
       | {reason:"accepted"|"members"|"settings"|"read"|"announcement"|"groupFiles"|"diff"|"rollback"|"suggestion"|"lock"; rev:Rev}
       | {reason:"execution"; rev:Rev; replyId:Id; executionSummary:ExecutionSummary}}
  | (RunRef & Update)
)
export type EventV2 = RunEvent
export type Runner = {
  probe:()=>Promise<EndpointHealth>
  open:(session:Session)=>Promise<void>
  send:(pack:ContextPack)=>Promise<void>
  cancel:(runId:Id,generation:number)=>Promise<void>
  close:()=>Promise<void>
  resume?:(session:Session)=>Promise<void>
}

export type RunEventListener = (next: Result<RunEvent>) => void
export type ChatsChangedListener = () => void
