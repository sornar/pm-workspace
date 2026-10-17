export const HIDDEN_HUMAN_ACTIVITY_ACTIONS=['LOGIN_SUCCESS','SAVE_VIEW','DELETE_VIEW','MARK_NOTIFICATION_READ'] as const;
export const isHumanActivity=(action:string)=>!HIDDEN_HUMAN_ACTIVITY_ACTIONS.includes(action as (typeof HIDDEN_HUMAN_ACTIVITY_ACTIONS)[number]);
