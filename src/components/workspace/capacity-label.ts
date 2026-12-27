import type {CapacityStatus} from '@/domain/fte-model';

const labels={
 AVAILABLE:['พร้อมรับงาน','Available'],
 BALANCED:['สมดุล','Balanced'],
 NEAR_CAPACITY:['ใกล้เต็มความจุ','Near capacity'],
 OVER_CAPACITY:['เกินความจุ','Over capacity']
} as const;
export function capacityLabel(status:CapacityStatus|null,th:boolean){
 return status?labels[status][th?0:1]:th?'ไม่พร้อมคำนวณ':'Capacity unavailable';
}
