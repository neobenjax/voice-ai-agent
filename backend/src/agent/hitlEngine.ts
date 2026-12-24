import crypto from 'crypto';
import { AppStore, PendingActionRecord } from '../db/store';
import { TOOL_SPEC_MAP, ToolSpec } from '../tools/registry';
import { ToolRegistryProvider } from '../tools/toolRouter';
import { Logger } from '../observability/logger';

export type HitlDecision = 'confirm' | 'always_approve' | 'cancel';

export interface HitlCheckResult {
  requiresApproval: boolean;
  pendingAction?: PendingActionRecord;
}

export class HitlEngine {
  constructor(
    private store: AppStore,
    private logger: Logger,
    private registry?: ToolRegistryProvider
  ) {}

  private resolveSpec(toolName: string): ToolSpec | undefined {
    return this.registry?.getToolSpec(toolName) ?? TOOL_SPEC_MAP.get(toolName);
  }

  /**
   * Checks whether a tool invocation needs Human-in-the-Loop approval.
   * All actions require HITL by default unless:
   *  - The tool is a pure local side-effect-free math tool (`autoApprove: true`), OR
   *  - The user has previously chosen "Always Approve" for a permitted non-harmful tool.
   */
  evaluateToolCall(params: {
    sessionId: string;
    traceId: string;
    toolName: string;
    args: Record<string, unknown>;
  }): HitlCheckResult {
    const spec = this.resolveSpec(params.toolName);
    if (!spec) {
      throw new Error(`Unregistered tool requested: ${params.toolName}`);
    }

    if (spec.autoApprove) {
      this.logger.debug('HITL bypassed for pure local deterministic tool', {
        trace_id: params.traceId,
        tool: spec.name,
      });
      return { requiresApproval: false };
    }

    // Check if an "Always Approve" rule exists AND this tool is allowed to be auto-approved
    if (spec.allowAlwaysApprove) {
      const rule = this.store.getHitlRule(spec.name);
      if (rule && rule.decision === 'always_approve') {
        this.logger.info('HITL auto-approved via saved Always Approve rule', {
          trace_id: params.traceId,
          tool: spec.name,
        });
        return { requiresApproval: false };
      }
    }

    const actionId = crypto.randomUUID();
    const summary = spec.summarize(params.args);
    const pendingAction = this.store.createPendingAction({
      action_id: actionId,
      session_id: params.sessionId,
      trace_id: params.traceId,
      tool_name: spec.name,
      tool_args_json: JSON.stringify(params.args),
      summary,
      risk_level: spec.riskLevel,
      allow_always_approve: spec.allowAlwaysApprove ? 1 : 0,
      status: 'pending',
    });

    this.logger.info('HITL confirmation required', {
      trace_id: params.traceId,
      action_id: actionId,
      tool: spec.name,
      risk_level: spec.riskLevel,
      allow_always_approve: spec.allowAlwaysApprove,
    });

    return { requiresApproval: true, pendingAction };
  }

  resolveDecision(
    actionId: string,
    decision: HitlDecision
  ): { action: PendingActionRecord; shouldExecute: boolean } {
    const action = this.store.getPendingAction(actionId);
    if (!action) {
      throw new Error(`Pending action not found: ${actionId}`);
    }
    if (action.status !== 'pending') {
      throw new Error(`Pending action ${actionId} is already ${action.status}`);
    }

    if (decision === 'cancel') {
      this.store.updatePendingActionStatus(actionId, 'cancelled');
      return { action: { ...action, status: 'cancelled' }, shouldExecute: false };
    }

    if (decision === 'always_approve') {
      const spec = this.resolveSpec(action.tool_name);
      if (spec && spec.allowAlwaysApprove) {
        this.store.setHitlRule(action.tool_name, 'always_approve');
        this.store.updatePendingActionStatus(actionId, 'always_approved');
        return { action: { ...action, status: 'always_approved' }, shouldExecute: true };
      }
      // High-risk tool: execute once, do not save always-approve rule
      this.store.updatePendingActionStatus(actionId, 'approved');
      return { action: { ...action, status: 'approved' }, shouldExecute: true };
    }

    this.store.updatePendingActionStatus(actionId, 'approved');
    return { action: { ...action, status: 'approved' }, shouldExecute: true };
  }

  markExecuted(actionId: string, succeeded: boolean): void {
    this.store.updatePendingActionStatus(actionId, succeeded ? 'executed' : 'failed');
  }
}
