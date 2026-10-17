'use client';
import {RefreshCw} from 'lucide-react';
export default function ErrorPage({reset}:{error:Error&{digest?:string};reset:()=>void}){return <main className="app-loading"><h1>เปิดหน้านี้ไม่สำเร็จ</h1><p>ข้อมูลที่บันทึกสำเร็จแล้วยังคงอยู่ โปรดลองเปิดหน้าใหม่</p><button className="button primary" onClick={reset}><RefreshCw size={16}/>ลองอีกครั้ง</button></main>;}
