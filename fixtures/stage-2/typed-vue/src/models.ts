export interface Reward {
  rewardId: number;
  name: string;
  detail?: { label: string };
  internalUnused: string;
}
export interface Result { total: number; list: Reward[] }
export interface Form { selectedId: number; note?: string; internalUnused: string }
