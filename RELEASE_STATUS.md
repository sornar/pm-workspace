# SmartKPI Release Status

## 27 ธันวาคม 2026 · 2.12.0 · PRODUCTION_VERIFIED

[SmartKPI](https://smartkpi.vercel.app/) ให้บริการ [NEXUS 2.12.0](docs/releases/2.12.0.md) จาก [2187d76](https://github.com/sornar/pm-workspace/commit/2187d765243c3efa1750db11aacc4f7edb8af583) แล้ว [Primary](https://github.com/sornar/pm-workspace/actions/runs/52065377614/attempts/1) และ [Fallback](https://github.com/sornar/pm-workspace/actions/runs/52063008534/attempts/1) ผ่าน CI ของแต่ละ commit ตรวจ Protected Preview และ G1–G6 ผ่านครบทั้ง Stage 29/29, Promote 33/33 และ enforce 36/36 เก็บ 2.11.0 สำหรับกู้คืน

ความพยายามก่อนหน้าหยุดก่อนปิดเขียน ระบบตรวจยืนยันว่าคำสั่งที่หมดอายุไม่มีผลและคืนค่าการกำหนดโดเมนอัตโนมัติก่อนเริ่มใหม่ รอบที่สำเร็จใช้เวลาประมาณ 12 นาทีระหว่างสั่งปิดและเปิดเขียน ตรวจเส้นทางและผู้เขียนใหม่ครบทั้งสามส่วน คืนค่าการกำหนดโดเมนแล้ว ฐานข้อมูลมีเหตุการณ์ยืนยันรุ่นตรงกับ commit หนึ่งรายการ

ตรวจหลังเผยแพร่ 6 ครั้งในช่วง 626 วินาที ผ่านทั้ง 6 ครั้ง การตรวจเป็นรายจุด มีช่วงห่างนานสุดประมาณ 398 วินาที ตรวจพื้นที่หลังเผยแพร่เสร็จแล้ว ดู[งบทรัพยากร](RESOURCE_BUDGET.md) และ[งานลดเวลาหยุดเขียน](BACKLOG.md)

## 26 ธันวาคม 2026 · 2.11.0 · PRODUCTION_VERIFIED

[SmartKPI](https://smartkpi.vercel.app/) ให้บริการ [โต๊ะประชุมและโต๊ะ KPI](docs/releases/2.11.0.md) จาก [โค้ด 2.11.0](https://github.com/sornar/pm-workspace/commit/e558d588ad599288196e115e0505fdb69e5f7e32) แล้ว ผู้ใช้เปิด Weekly Project Review จากวาระที่เลือก ดูผล KPI ที่เผยแพร่ และติดตามงานที่เกี่ยวข้องได้ทั้งในสำนักงาน 3D และรายการ 2D

[Primary](https://github.com/sornar/pm-workspace/actions/runs/51918168180/attempts/1) และ [Fallback](https://github.com/sornar/pm-workspace/actions/runs/51911796237/attempts/1) ผ่านการตรวจแยกตาม commit การตรวจ Protected Preview และ G1–G6 ผ่านครบทั้ง Stage 29/29, Promote 33/33 และ enforce 36/36 ไฟล์ที่ให้บริการจริงตรงกับแพ็กเกจทั้ง 5 ไฟล์ เก็บ 2.10.0 เป็นทางกู้คืนอย่างน้อย 14 วัน

ช่วงสลับรุ่น ระบบหยุดรับงานเขียนประมาณ 95 นาที เนื่องจากคำสั่งเปิดเขียนหมดอายุก่อนรับคำยืนยัน ระบบตรวจสอบว่าทั้งสองคำสั่งเดิมไม่มีผล แล้วเปิดเขียนให้ 2.11.0 เฉพาะรุ่นเดียวโดยคงเส้นทางเดิม คืน Auto-assign และตรวจสุขภาพ ความพร้อม กับการปฏิเสธคำขอที่ยังไม่เข้าสู่ระบบผ่าน 6 ครั้งใน 614.44 วินาที ตรวจสิทธิ์เขียนซ้ำเมื่อจบช่วงเฝ้าระวังบันทึก Change Log และ[ตรวจพื้นที่หลังเผยแพร่](RESOURCE_BUDGET.md)

## 26 ธันวาคม 2026 · 2.10.0 · PRODUCTION_VERIFIED

[SmartKPI](https://smartkpi.vercel.app/) ให้บริการ [2.10.0](docs/releases/2.10.0.md) จาก [`2a254e6`](https://github.com/sornar/pm-workspace/commit/2a254e6e07fcdacb6b63d3cf4b2a9afd7bf705bf) แล้ว สร้างและคัดลอกสรุปประชุมภาษาไทยหรืออังกฤษได้จาก Weekly Project Review ป้ายห้องในสำนักงาน 3D อ่านได้ชัดขึ้นในมุมที่กำหนด รุ่นนี้ใช้คำถามจากรายงานในระบบ

ตรวจ [Primary](https://github.com/sornar/pm-workspace/actions/runs/51873660536/attempts/1) และ [Fallback](https://github.com/sornar/pm-workspace/actions/runs/51870952575/attempts/1) แยกตาม commit ผ่าน Protected Preview และ G1–G6 ครบ Stage 29/29, Promote 33/33 และ enforce 36/36 ระบบเปิดเขียนเฉพาะ 2.10.0 และคืน Auto-assign แล้ว ไฟล์หลักของทั้งสองฟีเจอร์ตรงกับแพ็กเกจที่ตรวจไว้ เก็บ 2.9.1 ไว้กู้คืนอย่างน้อย 14 วัน

ตรวจสุขภาพ ความพร้อม และการปฏิเสธคำขอที่ไม่ได้เข้าสู่ระบบผ่าน 6 ครั้งใน 611.83 วินาที ตรวจซ้ำสิทธิ์เขียนหลังจบช่วงเฝ้าระวัง บันทึก Change Log สำเร็จหนึ่งครั้ง การตรวจพื้นที่หลังเผยแพร่เสร็จสมบูรณ์ ไม่มีไฟล์เข้าเกณฑ์ลบ

ตรวจการรวมโค้ดเข้า main แยกจากการเผยแพร่ [Verify รอบแรก](https://github.com/sornar/pm-workspace/actions/runs/51894053076/attempts/1) ผ่านทั้ง 8 ชุด แต่ CodeQL พบการเปรียบเทียบชื่อโดเมนด้วยส่วนท้ายในชุดทดสอบ Playwright จึงเปลี่ยนให้ตรวจ origin เต็มและปิดกั้น HTTP(S) ภายนอกก่อนจับคู่ API จำลอง การแก้นี้ไม่เปลี่ยนโค้ดที่ให้บริการ

## 20 ธันวาคม 2026 · 2.9.1 · PRODUCTION_VERIFIED

[SmartKPI](https://smartkpi.vercel.app/) ใช้ [2.9.1](docs/releases/2.9.1.md) จาก `9008e3d` แล้ว โหมดเดินในสำนักงาน 3D คงตำแหน่ง ทิศทาง และห้องที่แสดงบนแผงข้อมูลเมื่อปรับขนาดมุมมองหรือคุณภาพกราฟิก

ผ่าน G1–G6, Stage 29/29, Promote 33/33 และการตรวจ Production แบบ enforce 36/36 รายการ ไฟล์ที่ให้บริการตรงกับแพ็กเกจ ระบบเปิดรับงานเขียนบนรุ่นใหม่และคืน Auto-assign แล้ว ตรวจสุขภาพและความพร้อมผ่าน 6 ครั้งในช่วง 10 นาที 14 วินาที ระบบปฏิเสธคำขอข้อมูลจากผู้ที่ไม่ได้เข้าสู่ระบบทุกครั้ง บันทึกผลใน Change Log แล้วและเก็บ 2.9.0 ไว้สำหรับกู้คืนอย่างน้อย 14 วัน

ตรวจ [แพ็กเกจ 2.9.1](https://github.com/sornar/pm-workspace/actions/runs/50501065808/attempts/1) และ [แพ็กเกจสำรอง 2.9.0](https://github.com/sornar/pm-workspace/actions/runs/50501065534/attempts/1) ตาม commit ของแต่ละรุ่น รวม 2.9.0 เข้า main ผ่าน [PR #12](https://github.com/sornar/pm-workspace/pull/12) และตรวจ [ผลบน main](https://github.com/sornar/pm-workspace/actions/runs/50496019256/attempts/1) แล้ว

## 19 ธันวาคม 2026 · 2.9.0 · PRODUCTION_VERIFIED

[SmartKPI](https://smartkpi.vercel.app/) ให้บริการ [Issue Management & Release Center](docs/releases/2.9.0.md) จาก `d92b80b` แล้ว ผ่าน G1–G6 และการตรวจหลังปล่อยรุ่น 36/36 รายการ ตรวจไฟล์ที่ให้บริการตรงกับแพ็กเกจ พร้อมตรวจสุขภาพ ความพร้อมและการปฏิเสธผู้ที่ยังไม่เข้าสู่ระบบ 6 ครั้งในช่วง 18 นาที 18 วินาที หลังคืน Auto-assign ระบบบันทึกผลการปล่อยรุ่นใน Change Log แล้ว

ใช้ผล [Verify 2.9.0](https://github.com/sornar/pm-workspace/actions/runs/50455590395/attempts/1) และ [Verify 2.8.2](https://github.com/sornar/pm-workspace/actions/runs/50439617812/attempts/1) ตาม commit จริง เก็บ 2.8.2 ไว้สำหรับกู้คืนอย่างน้อย 14 วัน

## 17 ธันวาคม 2026 · 2.8.2 · PRODUCTION_VERIFIED

[SmartKPI](https://smartkpi.vercel.app/) ให้บริการ [2.8.2](docs/releases/2.8.2.md) จาก [5afb584](https://github.com/sornar/pm-workspace/commit/5afb58430d6ac913a491db3b5505c5cbf39a163c) โดยมี [2.8.1](docs/releases/2.8.1.md) เป็นรุ่นสำรอง

ผ่าน G1–G6 ครบทั้ง Stage 29/29, Promote 33/33 และ enforce 36/36 ตรวจซ้ำหลังเปิดใช้งาน 10 นาทีแล้วพบว่าไฟล์ที่เว็บส่งตรงกับแพ็กเกจ จุดตรวจสุขภาพและความพร้อมตอบ 200 ส่วน API ที่ต้องเข้าสู่ระบบตอบ 401 เมื่อไม่ระบุตัวตน

## 16 ธันวาคม 2026 · 2.8.1 · PRODUCTION_VERIFIED

[SmartKPI](https://smartkpi.vercel.app/) และ main ตรงกับ [90d0316](https://github.com/sornar/pm-workspace/commit/90d03167e219d0ac92e837c1820db6bf98be52b7) ของ [2.8.1](docs/releases/2.8.1.md) ผ่าน G1–G6 ครบทั้ง Stage 29/29, Promote 33/33 และ enforce 36/36 ใช้ [2.8.0](docs/releases/2.8.0.md) เป็นรุ่นสำรอง

ตรวจไฟล์ที่ให้บริการทั้งเวลา 09:35:38 และ 09:45:41 น. ตามเวลาไทย รหัสรุ่นตรงกัน ผล health และ readiness เป็น HTTP 200 การขอข้อมูลโดยไม่เข้าสู่ระบบถูกปฏิเสธด้วย HTTP 401 เปิดรับงานเขียนและคืนค่าการกำหนดโดเมนแล้ว

[Verify บน main](https://github.com/sornar/pm-workspace/actions/runs/49705834420) และ [CodeQL ทั้งสามงาน](https://github.com/sornar/pm-workspace/actions/runs/49705832748) ผ่านครั้งแรก ตรวจพื้นที่หลังเผยแพร่เสร็จแล้ว เก็บหลักฐานและชุดกู้คืนตามระยะเวลาที่กำหนด

## 15 ธันวาคม 2026 · 2.8.0 · PRODUCTION_VERIFIED

[SmartKPI](https://smartkpi.vercel.app/) ใช้ [2.8.0](docs/releases/2.8.0.md) ที่ [0b13010](https://github.com/sornar/pm-workspace/commit/0b1301072cdcccb343c6d96de138d5651c7694e1) ผ่าน [Verify รุ่นหลัก](https://github.com/sornar/pm-workspace/actions/runs/49477548806) และ [Verify รุ่นสำรอง 2.7.2](https://github.com/sornar/pm-workspace/actions/runs/49477548384) แล้ว ผลตรวจ Stage 29/29, Promote 33/33 และ enforce 36/36 ผ่านครบ G1–G6

เวลาไทย 15:39:38 และ 15:49:51 น. ไฟล์แอปที่ให้บริการตรงกับแพ็กเกจรุ่นนี้ทั้งสองครั้ง ระบบตอบ health และ readiness ด้วย HTTP 200 และปฏิเสธการเปิดข้อมูลโดยไม่เข้าสู่ระบบด้วย HTTP 401 คืนค่าการกำหนดโดเมนเดิมแล้ว มีแพ็กเกจสำรองที่ตรวจสอบแล้ว ไม่มีการเปลี่ยน schema

การตรวจพื้นที่หลังเผยแพร่เสร็จแล้ว เก็บหลักฐานและชุดกู้คืนตามระยะเวลาที่กำหนด ดู [ผลการวัด](docs/releases/2.8.0.md) และ [รายการติดตาม](BACKLOG.md)

## 15 ธันวาคม 2026 · 2.7.2 · PRODUCTION_VERIFIED

เผยแพร่ [2.7.2](docs/releases/2.7.2.md) ที่ b63bec1 แล้ว [รุ่นหลัก](https://github.com/sornar/pm-workspace/actions/runs/49435955080) และ [รุ่นสำรอง](https://github.com/sornar/pm-workspace/actions/runs/49435955113) ผ่านครั้งแรกบน GitHub Free Public ครบทั้งการตรวจและการสร้างแพ็กเกจ ผ่าน Protected Preview และ G1–G6 บน release host ตรวจ Stage 29/29, Promote 33/33 และ enforce 36/36 จากหลักฐานที่ลงนามแล้ว เก็บ 2.7.1 ที่ cb09417 พร้อมหลักฐานตามระยะกู้คืนเดิม

ยืนยันการรับงานเขียนเวลา 10:34 น. ตามเวลาไทย ตรวจรุ่นที่เว็บจริงให้บริการและผล 200/200/401 ตามที่คาด เฝ้าดูครบ 10 นาทีโดยไม่มีข้อผิดพลาด ตรวจพื้นที่หลังเผยแพร่แล้ว ไม่พบไฟล์ที่ลบเพิ่มได้อย่างปลอดภัย จากนั้นอัปเดต [main](https://github.com/sornar/pm-workspace/actions/runs/49457986180) ไปยัง commit เดียวกันโดยตรง ผลตรวจ CI ทั้ง 8 รายการและ audit ผ่านครั้งแรก ตรวจเว็บจริงซ้ำผ่านเมื่อ 11:02 น.

[CodeQL](https://github.com/sornar/pm-workspace/actions/runs/49457985392) วิเคราะห์ครบทั้งสามชุด ยังมีข้อแจ้งเตือนระดับสูง 1 รายการและปานกลาง 3 รายการบน main การแก้ในสาขาทดลองต้องตรวจอีกครั้งก่อนรวม ดู [งานถัดไป](BACKLOG.md)

ต้นแบบ 3D แยกสาขาไว้ ป้ายในโหมด High หลังแก้มีพิกเซลแตกต่างจากภาพอ้างอิงในกรอบวัด 0 จุดที่เกณฑ์ส่วนต่างสีมากกว่า 5 ต่อช่อง ทั้ง desktop และ mobile จำลอง เทียบกับ 99 และ 194 จุดก่อนแก้ ทดสอบรูปทรงผ่าน 3 กรณีและเบราว์เซอร์ผ่าน 8 กรณี ผลวัด Intel Iris Xe โหมด Medium และ Low อย่างละ 240 เฟรมอยู่ที่ประมาณ 60 รอบส่งเฟรมต่อวินาที p95 17.6 ms ต่อระดับ รวม 58 draw calls เพิ่ม 1,116 สามเหลี่ยมและ 7,068 ไบต์ในบัฟเฟอร์ที่ติดตามต่อระดับ ยังไม่ได้วัดการแสดงผลบนจอสัมผัสจริง

### ต้นแบบ 3D ในเครื่อง

ทดสอบบน Windows ด้วย Chromium SwiftShader และ PostgreSQL 17.12 แยก เก็บ 240 เฟรมต่อระดับหลัง 20 เฟรมแรก ใช้ข้อมูลจำลอง มุม Team ที่ 1,440 × 960 พิกเซล

| ตัวชี้วัด | Medium เดิม → ทดลอง | Low เดิม → ทดลอง |
| --- | --- | --- |
| จำนวนสามเหลี่ยมต่อเฟรม | 48,311 → 28,943 | 38,807 → 26,351 |
| คำสั่งวาดต่อเฟรม | 66 → 58 | 66 → 58 |
| บัฟเฟอร์จุดยอดและดัชนี (ไบต์) | 899,504 → 615,856 | 1,053,690 → 775,514 |
| เวลาส่งเฟรมเฉลี่ย (ms) | 79.81 → 76.73 | 51.15 → 54.77 |
| p95 (ms) | 107.4 → 128.6 | 77.1 → 84.4 |

ค่าบัฟเฟอร์วัดจาก WebGL ไม่รวมพื้นผิวหรือหน่วยความจำรวม เวลาเริ่มวาดที่วัดครั้งเดียวในรอบยาวเพิ่มจาก 926 เป็น 1,020 ms ผลเวลาเฟรมยังแปรผัน จึงคงต้นแบบแยกไว้ แยกผล GPU ไว้ด้านล่าง

บน Intel Iris Xe ผ่าน Direct3D 11 วัดช่วงเวลาส่งเฟรม 240 ครั้งต่อระดับหลังอุ่นเครื่อง 20 เฟรม จาก b63bec1 ไป f7c7098 จำนวนคำสั่งวาดลดจาก 66 เป็น 58 ครั้งต่อเฟรม ทั้งคู่ส่งได้ประมาณ 60 เฟรมต่อวินาที ค่า p95 เท่ากันที่ 17.7 ms ใน Medium และ 17.6 ms ใน Low การเปิดครั้งเดียวใช้เวลา 1,043.9 และ 1,108.9 ms ตามลำดับ ต้องวัดซ้ำก่อนสรุป เวลาส่งเฟรมไม่ได้วัดเวลาที่ภาพปรากฏบนจอ

ติดตั้งแบบ offline ปิด lifecycle scripts ผ่าน ตรวจ unit 919, Classic KPI 123, เรขาคณิต 2 และแผนงบ 3 ผ่าน ตรวจชนิดข้อมูลและ build ผ่าน lint มีคำเตือนเดิม 279 รายการ ไม่มี error ตรวจ npm audit เฉพาะ runtime ไม่พบช่องโหว่ ทดสอบ PostgreSQL เฉพาะส่วนที่เกี่ยวข้อง 8 รายการผ่านหลังแก้การรันชนพอร์ต และ E2E 10 รายการผ่าน ทดสอบหน้าจอไทยและอังกฤษด้วย axe การกรองงาน การใช้แป้นพิมพ์และสัมผัส การปรับคุณภาพ และการกู้คืน 2D ผลชุดเต็มเดิมของ 2.7.2 ยังคงแยกจากผลต้นแบบ

## 14 ธันวาคม 2026 · 2.7.2 · RESOURCE_LIMITED

[รุ่นปรับการเปิดสำนักงาน](docs/releases/2.7.2.md) อยู่ระหว่างตรวจในเครื่อง ยังไม่มี CI, Preview, Stage หรือ Promote ของรุ่นนี้ โควตา [GitHub Actions](RESOURCE_BUDGET.md) ที่เหลือหลังสำรองสำหรับการกู้คืนไม่พอสำหรับงานตรวจและสร้างชุดไฟล์ 2.7.1 ยังให้บริการบน Production

## 13 ธันวาคม 2026 · 2.7.1 · PRODUCTION_VERIFIED

[เปิด SmartKPI](https://smartkpi.vercel.app/) · [วิธีใช้งาน](docs/releases/2.7.1.md) · [ผลการวัดและการตรวจ](docs/releases/2.7.1.md#verification) · [งบประมาณ](RESOURCE_BUDGET.md)

ปิด P1 ที่พบหลังเผยแพร่ 2.7.0 ผู้ใช้เปิดงานด้วย Enter หลังเปลี่ยนตัวกรองได้โดยไม่สร้าง canvas ใหม่ ระหว่างโหลด ระบบซ่อนรายการเดิมและปิดการเลือกงานชั่วคราว เมื่อตอบกลับจึงแสดงรายการที่มีสิทธิ์เปิด

- Production และ main ตรงกับ [cb09417](https://github.com/sornar/pm-workspace/commit/cb094173a97d221460c413a014865852922af091) ต้นไม้ 1986b842b92c9371481e8c2e8fd876244763c86e ใช้ชุดไฟล์ 16662366174 จาก [CI รุ่นหลัก](https://github.com/sornar/pm-workspace/actions/runs/49078831988) รอบ 1 ยืนยัน Preview ที่จำกัดการเข้าถึงและแหล่งที่มาของไฟล์ก่อนย้าย
- [การทดสอบเพื่อใช้ 2.7.0 เป็นรุ่นสำรอง](https://github.com/sornar/pm-workspace/actions/runs/49076284596) ไม่ผ่านเกณฑ์เดิม จึงแยกรุ่นที่ให้บริการอยู่เดิม bf20398 ออกจาก [รุ่นสำรอง 2.6.2](https://github.com/sornar/pm-workspace/actions/runs/49060129437) ที่ผ่านการตรวจซ้ำ ชุดไฟล์ 16654252227 ถ้าต้องกู้คืน ผู้ใช้จะกลับไปใช้พื้นที่ทำงานรุ่นก่อนชั่วคราว ต้องรักษารุ่นสำรองถึงอย่างน้อย 27 ธ.ค. 2026 เวลา 17:24:32 น. ICT และตรวจสิทธิ์ใหม่ก่อนใช้
- ผ่าน G1–G6 ทั้ง Stage 29/29, preflight 33/33 และ enforce 36/36 เมื่อ 17:01:13 น. ICT รหัสออก 0 และ releaseReady=true ผลรายงาน SHA-256 be2cfcadca72b4f6671b83f10227b98d6acf946928c4a16954f2609b7cdf5f34
- ปิดเขียนเวลา 16:45:56.951 น. ยืนยันเส้นทางเวลา 16:49:53.855 น. และยืนยันว่าเขียนได้ที่ epoch 11 เวลา 16:52:37.933 น. เวลาปิดถึงยืนยันเปิดไม่เกิน 400.982 วินาที ไม่มีรายการค้างทั้งสองคิว คืนการกำหนดโดเมนอัตโนมัติเวลา 16:59:05 น. ไม่มีการย้อนรุ่น
- [CI บน main](https://github.com/sornar/pm-workspace/actions/runs/49096097452) ผ่านรอบ 1 ใช้เวลา 19 นาที 23 วินาที ถึง 17:23:08 น. ICT ตรวจหลักฐาน 16669039166 ตรงกับ SHA และ workflow เดิม ได้ผล health 200, readiness 200, ไม่มีเซสชัน 401 และ hash ของ JavaScript ตรง 4/4 ไฟล์ การตรวจ Production จำกัดที่การอ่าน ส่วนการทดสอบกระบวนงานใช้ข้อมูลแยกในสภาพแวดล้อมทดสอบ
- ติดตาม deployment ตั้งแต่ 16:48:10 ถึง 17:25:26 น. ICT พบ 48 บันทึก ในจำนวนนี้เป็น HTTP 26 รายการ (200 จำนวน 22, 401 จำนวน 4) ไม่พบ 5xx หรือข้อความระดับ warning, error หรือ fatal ในช่วงที่ตรวจ

### ผลการส่งมอบรอบนี้

เผยแพร่ 2 ครั้งในวันที่ 13 ธ.ค. ต้องแก้หลังเผยแพร่ 1 ใน 2 ครั้ง เมื่อพบการเปิดรายละเอียดเกินเวลาใน CI บน main ไม่พบหลักฐานยืนยันผลกระทบต่อผู้ใช้จริง จากผลล้มครั้งแรกเวลา 12:00:45 ถึงยืนยันเปิดเขียน 2.7.1 ใช้เวลา 4 ชม. 51 นาที 53 วินาที จาก commit รุ่นแก้ไขเวลา 13:16:16 ถึงยืนยันเปิดเขียนใช้เวลา 3 ชม. 36 นาที 22 วินาที ระยะเวลาแก้ไขรวมการตรวจสอบและรออนุมัติ แยกจากเวลาระงับการเขียนชั่วคราว การตัดสินใจของ PM ครอบคลุมงบ CI ทีละงาน รุ่นสำรองที่เปลี่ยน และการอนุมัติ Promote เมื่อผ่านเงื่อนไข โดยยังใช้ permit เฉพาะคู่และการควบคุมของ host ทุกครั้ง

ประวัติด้านล่างบันทึกสถานะ ณ เวลาของแต่ละรุ่น

## 13 ธันวาคม 2026 · 2.7.0 · GATE_BLOCKED หลังย้ายระบบ

[เปิด SmartKPI](https://smartkpi.vercel.app/) · [คู่มือและผลวัด](docs/releases/2.7.0.md) · [ทรัพยากร](RESOURCE_BUDGET.md)

- GitHub main และ Production เป็น bf203981d670aa3155c093650b982027b7cda5e5 ต้นไม้ 8b5e21eb9b275e7e5f39623dc5238141fc216967 เผยแพร่จากชุดไฟล์ 16654063665 ของ [CI รุ่น 2.7.0](https://github.com/sornar/pm-workspace/actions/runs/49060129577) ผ่านครั้งแรก [CI สำรอง 2.6.2](https://github.com/sornar/pm-workspace/actions/runs/49060129437) ผ่านครั้งแรกเช่นกัน ใช้ชุดไฟล์ 16654252227
- ขณะ Promote ผลของ release ref ผ่าน G1–G6 รวม Stage 29/29, preflight 33/33 และ enforce 36/36 ที่ 11:45:38 น. ICT ตรวจแหล่งที่มา 673 ไฟล์ releaseReady=true และ exit 0 ผลตรวจทางการ SHA-256 1aed2144b53f6ed41038e65bef1f07ae59f6f889f52538c6c0b96a262b2ba0ed
- ระงับการเขียนชั่วคราวที่ epoch 9 เวลา 11:30:36 น. ยืนยันเส้นทางใหม่เวลา 11:34:07 น. ตรวจพบเปิดเขียน epoch 10 เวลา 11:38:51 น. และ 11:41:59 น. ไม่มีงานค้างทั้งสองคิว คืนการตั้งค่าอัตโนมัติเวลา 11:45:22 น. ไม่ต้องย้อนรุ่น เก็บ 2.6.2 เป็นรุ่นสำรองอย่างน้อยถึง 27 ธ.ค. 2026 เวลา 12:51:44.092 น. ICT
- [ทดสอบบน main](https://github.com/sornar/pm-workspace/actions/runs/49068401807) ทั้ง 2 ครั้งไม่ผ่านการเปิดรายละเอียดงานด้วย Enter หลังกรองใน 3D ที่ 1440 px รอบแรกเกิดทั้งไทยและอังกฤษ รอบสองเกิดภาษาอังกฤษ จึงคงสถานะ GATE_BLOCKED ระหว่างแก้ไขและตรวจซ้ำ ห้ามใช้ผลของรุ่นเดิมแทน commit ที่แก้ไข
- อ่าน health และ readiness ได้ 200 ส่วน bootstrap ไม่มีเซสชันได้ 401 ตามคาด จากเวลา 11:34:07 ถึง 12:28:25 น. พบสถานะ HTTP 27 รายการ ไม่พบ 5xx ในผลที่ได้รับ
- รายละเอียดหลักฐานที่ลงนามและข้อมูลการปฏิบัติการอยู่ในคลังควบคุมของรอบ bf203981d670 การทดสอบฟังก์ชันตามสิทธิ์ใช้ข้อมูลจำลอง ไม่มีการทดสอบเขียนข้อมูลธุรกิจบน Production

### การแก้ไข P1 ที่รอปล่อย

[สาขาแก้ไข e30f65b](https://github.com/sornar/pm-workspace/commit/e30f65be54418438f31d0c20db310b77972d7f3f) ใช้ canvas เดิมขณะเปลี่ยนตัวกรอง ซ่อนงานระหว่างรอข้อมูลและตรวจว่ารายการเก่าหายไป การทดสอบเฉพาะจุดในเครื่องผ่าน 36/36 และ [CI ครั้งที่ 1](https://github.com/sornar/pm-workspace/actions/runs/49072532904) ผ่านทั้งงาน ตรวจที่มาของหลักฐาน 16659582468 แล้ว การตรวจนี้ไม่ได้สร้างชุดไฟล์สำหรับปล่อยรุ่น และไม่เปลี่ยนผล CI ของ main

ณ เวลา 13:02 น. ICT health และ readiness ของ bf20398 ตอบ 200 ทั้งคู่ คำขอไม่มีเซสชันตอบ 401 ผู้ที่เปิดงานช้าหลังเปลี่ยนตัวกรองเลือก **รายการ 2D** ได้ ต้องมีงบการตรวจในสิทธิ์ฟรีเพียงพอ ตรวจคู่ใหม่ครบ G1–G6 และได้รับสิทธิ์เฉพาะรุ่นก่อนย้ายระบบอีกครั้ง

### ประวัติระหว่างพัฒนา

[Immersive workspace](docs/releases/2.7.0.md) เริ่มจาก main `57dfb8db13ed5cf2405be16b3c8fda28e9739e18` รุ่น 2.6.2 ซึ่งตรวจพบที่ [Production](https://smartkpi.vercel.app/) เมื่อเริ่มรอบนี้ ตรวจพบ main CI 49044508503 สำเร็จสำหรับ 2.6.2 เท่านั้น

ผลทดสอบของ 2.7.0 เก็บตาม SHA ในหลักฐานภายใน ต้องตรวจ G1–G6 และใช้ release host ตาม [ขั้นตอนตรวจรุ่น](docs/release-verification.md) ทุกครั้ง รักษา 2.6.2 เป็นเป้าหมาย fallback ที่ต้องพิสูจน์กับชุดแพ็กเกจจริง ไม่มีการเปลี่ยนฐานข้อมูล สัญญา API หรือสิทธิ์

## 11 ธันวาคม 2026 · Candidate 2.3.0

Weekly Project Review เปิดคิวงานที่ยังไม่มีกำหนดส่งตามโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือก Task list ใช้เงื่อนไขเดียวกันกับยอดในรายงาน Production ตรวจที่ 2.2.0 และจะสลับเมื่อ G1–G6 พร้อมกับสิทธิ์สำหรับรอบ 2.3.0 [ขอบเขตและการตรวจ](docs/releases/2.3.0.md)

## 11 ธันวาคม 2026 · Production verified 2.2.0

โดเมนหลักใช้ Primary `b041757149696ed294588b7843a47af3ec47c0f6` บน `dpl_AbTW1NR4vZCVopEdb4b46dRPeNAX` ที่สิงคโปร์ ผู้ใช้เลือกผู้รับผิดชอบใน Weekly Project Review แล้วเปิดคิวงานด้วยตัวกรองเดิมได้ [Production](https://smartkpi.vercel.app/) · [รายละเอียด release](docs/releases/2.2.0.md)

Preflight ผ่าน 33/33 และ official live enforce ผ่าน 36/36 ฐานเปิด epoch 2 ให้ Primary สามบัญชี เวลา 18:30 น. คืน Auto-assign เป็น ON ยืนยันอีกครั้งเวลา 18:31 น. ว่า canonical ยังชี้ Primary และ health/readiness ผ่าน ติดตาม 10 นาทีหลังเปิดเขียน พบ error/fatal 0 รายการ

Fallback 2.1.0 `38675ca` บน `dpl_64wHrDjQa6rB89AmuF6XJ9JXwiAk` เก็บถึง 25 ธันวาคม เวลา 18:30 น. เขตเวลาไทย ฟีเจอร์ลำดับถัดไปคือคิวงานที่ยังไม่มีกำหนดส่ง [Backlog](BACKLOG.md)

## ประวัติก่อน release 2.2.0 · 11 ธันวาคม 2026

ฟีเจอร์ที่เลือกคือกรอง Weekly Project Review ตามผู้รับผิดชอบ โดยใช้ตัวกรอง owner ของ Task list และสิทธิ์ project/team เดิม. รุ่น Production ที่ใช้งานระหว่างเตรียม candidate คือ 2.1.0.

PM ให้ทดสอบรุ่นนี้ในเครื่องและ GitHub CI และให้เตรียม Preview ก่อนรออนุมัติ Production. รอบ 2.2.0 ต้องมีหลักฐานของ candidate และ approval ของตนเอง. ผลการทดสอบของ 2.1.0 ด้านล่างเป็นประวัติของรุ่นนั้น. [Backlog](BACKLOG.md) · [Release gates](docs/release-verification.md)

## 10 ธันวาคม 2026

**PRODUCTION_VERIFIED · SmartKPI 2.1.0** วันที่ 10 ธันวาคม 2026 Canonical ให้บริการ `4e5e98ec4aa4eff3cc7ebfd07af629380563cee9` จาก `dpl_E8cstXQSXsvfojB7tsWieNtg7vkW` Official live verifier ให้ `releaseReady=true` หลังตรวจหลักฐานที่ลงนาม 34 รายการและ raw Git 638 paths. [Production](https://smartkpi.vercel.app/) · [Candidate commit](https://github.com/sornar/pm-workspace/commit/4e5e98ec4aa4eff3cc7ebfd07af629380563cee9)

### Verification ของ 2.1.0

- Primary `4e5e98ec4aa4eff3cc7ebfd07af629380563cee9` (tree `49916b3682bc4b157309c21d6336ddef19c015f6`) เปิดคิว Blocked, Overdue และ In review จาก Weekly Project Review โดยคงโปรเจกต์ ทีม และขอบเขตสิทธิ์เดิม Compatible fallback คือ `6e7565704f3650470888e347bc3589adbe2437fd`. [Changelog](CHANGELOG.md)
- Hosted CI ผ่าน 8 checks บน primary ตรง SHA, attempt 1 ได้แก่ Unit, Classic KPI, Lint, Typecheck, Build, PostgreSQL, CSV repeat และ Browser E2E. Hosted dependency audit พบ 0 advisories. ในเครื่อง Windows Native E2E ผ่าน 207/207 และ serial PostgreSQL ผ่าน 118/118 เวลา 14:16:16 ICT. Runner คืน exit 0 และปิด PostgreSQL fixture แล้ว. [GitHub Actions Verify](https://github.com/sornar/pm-workspace/actions/runs/48483862108)
- Preview artifacts ตรง SHA คือ `16372808074` (primary) และ `16367060882` (fallback). Production-target archives คือ `16372118886` และ `16370546131` ตามลำดับ ตรวจ Build Root `.` และ Windows upload tree ของทั้งคู่แล้ว. [Primary Production packaging](https://github.com/sornar/pm-workspace/actions/runs/48486635029) · [Fallback Production packaging](https://github.com/sornar/pm-workspace/actions/runs/48480661757)
- Protected Preview e23 R3 ที่ Singapore (`sin1`) ยืนยัน exact primary `dpl_DqTf34nPfdp9bzRb38Fk23NqYowb` และ fallback `dpl_4Z8A3SJJ4WGoSCC7xuQavb3EBNJG`. Provider runtime logs ยืนยัน Workspace, KPI และ ingress ครบสาม startup identities ต่อ deployment ผ่าน TLS 1.3. Shared Preview alias ตอบ `/api/ready` สำเร็จทั้งสอง deployment ก่อนเปิด native epoch ของแต่ละฝั่ง
- ผล automated workflows ของ Primary epoch 2 เวลา 19:41:49 ICT ครบ 5 lanes ตามขอบเขต R3. Classic KPI, KPI Period, Workspace และ Recurring BAU มีผล commit และตรวจ receipt. Team ใช้สิทธิ์ operator ที่กำหนด ทดลอง rename ใน transaction แล้ว rollback พร้อมยืนยันข้อมูลเดิม. รอบนี้ใช้ synthetic actors และอ่าน role visibility กับ privilege metadata. Google role sign-in และ active authorization denial probes อยู่นอกผลการรันนี้
- Hosted clean rollback ผ่านในขอบเขต Classic KPI และ Workspace. Primary ปิด writer pools ก่อน cutoff. Fallback อ่านและ replay ผลเดิม แล้ว commit และ replay รายการใหม่. Primary receipts ได้ ordinal 40 และ 41 ใน epoch 2 และ Fallback ได้ 42 และ 43 ใน epoch 3. Native cutoff high-water คือ 41 และ 43 ตามลำดับ. รอบปิดสุดท้ายเป็น `closed/3` โดยไม่มี reserved, quarantined, unknown outbox หรือ held lanes ค้าง
- Passive monitor อ่าน identity และ backend PID เดิมของ Primary ทั้งสาม store ก่อน cutoff หลัง cutoff และหลังเปิด Fallback แล้วปิด clients ครบ. Metadata ของ writer รุ่นก่อนถูกอ่านยืนยันแยกต่างหาก. ผล current-writer predicate ยัง unverified และการลองเขียนจาก retained sessions มีสถานะ `NOT_RUN` ใน R3. Synthetic PostgreSQL loopback ของคู่เดียวกันเคยตรวจ active stale-write denial และ fresh Classic replay ผ่าน โดยใช้ cutoff high-water 3
- เวลา 19:49:20 ICT shared Preview alias คืนไปที่ `dpl_4VbLXmkv3rTUhDTKK9jKyY7bbNLS` และยืนยัน Vercel SSO. คืนสิทธิ์ชั่วคราวทั้งเก้าบัญชีและปิดฐาน fixture ทั้งสาม. ตรวจซ้ำพบ 0 temporary logins, sessions และ guards รวมถึงตรวจว่าไฟล์ credential ชั่วคราวทั้งสี่รายการถูกล้างแล้ว

Checkpoint ก่อน R3 เวลา 13:57 ICT บันทึกว่ารอบ e23 ก่อนหน้าหยุดที่ Primary readiness ขณะ native state เป็น `closed/1`. รอบนั้นทำ role workflows ไป 0/5 และคืนสิทธิ์ครบตาม `e23-r2-browser-stop-restoration-20261210.json`

### Production preparation

- เวลา 19:49 ICT Vercel ยังผูกกับ `sornar/smartkpi:main` และ Supabase มี migration เดิม 27 รายการ เวลา 20:19:51 ICT อ่านยืนยันการตัด Git link เดิมตามอนุมัติ Production release ใช้ gated pipeline ของ `sornar/pm-workspace` และ canonical ยังชี้ไป 2.0.1
- ผู้ใช้อนุมัติการดำเนินการแบบ sole operator และส่ง PGP ciphertext ของ Production 6 รายการไปยัง release host ด้วย Windows DPAPI ก่อนส่งเฉพาะ runtime values ของแต่ละ slot ให้ Vercel Production อ่านยืนยัน `autoAssignCustomDomains=false` เวลา 20:23:04 ICT ในรอบ `c9da2510` ภายใต้ lease ถึง 21:34 ICT มีคำอนุมัติให้คืนค่าเดิมเมื่อปิดช่วง release
- SQL Editor ใช้ compatibility migrations `20261202000100` ถึง `20261202000700` แยก 7 transactions โดยตรวจ ledger หลังแต่ละรายการ เวลา 20:41:22 ICT ตรวจครบ 34 migration records และยืนยัน raw source SHA-256 ของทั้ง 7 รายการ Native state เป็น `compatibility/0`, `legacyWriteHold=false` และ writers, admissions, cutoffs เป็น 0 ทั้งหมด ฐานยังรองรับ write path ของ 2.0.1 ตาม compatibility mode.
- Staged Production `sin1` มี Primary `dpl_E8cstXQSXsvfojB7tsWieNtg7vkW` และ Fallback `dpl_Q479nXHSJZsDEE7u8zfsZMv4NKUj` ตรงคู่ SHA และ archive ทั้งสอง ตรวจ provider runtime bindings ของ Workspace, KPI และ ingress ผ่าน TLS 1.3 ทั้งสอง slot
- เวลา 21:28:18 ICT ตรวจ fresh TLS 1.3 และ SCRAM-SHA-256 พร้อม effective startup OIDs เดิมครบหกบัญชี แผนเดิมเริ่ม 10 ธันวาคม 2026 เวลา 21:19:29.335 ICT กำหนดอายุบัญชี 90 วันถึง 10 มีนาคม 2027 เวลา 21:19:29.335 ICT และรักษา Fallback 14 วันถึง 24 ธันวาคม 2026 เวลา 21:19:29.335 ICT ผู้รับผิดชอบ rotation คือ `PM`
- ผู้ใช้อนุมัติหน้าต่างต่อเนื่องถึง 23:00 ICT รอบ `c9da2510` สำหรับ immutable pair และหก OIDs เดิม ตรวจ official preflight ใหม่ก่อนเริ่ม write hold หรือย้าย canonical และคืนค่า auto-assignment ตามขอบเขตเมื่อปิดช่วง

### Production cutover และการตรวจหลังปล่อย

| เวลา ICT | ผลที่ตรวจได้ |
| --- | --- |
| 21:46:32.096 | Supabase บันทึก cutoff ของ epoch 0, high-water 0 และปิดทางเขียนเดิมที่อยู่ใต้ native guard |
| 21:55:38.896–22:03:17.247 | ส่งคำขอย้าย canonical ไป Primary และตรวจ alias ยืนยันจาก provider หลัง 7 นาที 38.351 วินาที |
| 22:04:28.102 | การอ่านฐานจากอีก session ยืนยัน native `open/1` ของ Primary มี writer 3 รายการ และ held lanes, quarantined admissions กับ unknown outbox เป็น 0 ครบ เวลานี้เป็นเวลาอ่านผล ระยะ cutoff ถึงอ่านยืนยันการเปิดเท่ากับ 17 นาที 56.006 วินาที |
| 22:05:13–22:05:30 | JavaScript จาก canonical ยืนยันเวอร์ชัน `2.1.0` และ SHA ตรง Git, `/api/health` กับ `/api/ready` ตอบ 200 และ `/api/bootstrap` แบบ anonymous ตอบ 401 `UNAUTHENTICATED` |
| 22:08:30.231 | Vercel ยืนยันคืน `autoAssignCustomDomains=true` แล้ว Git link เดิมยังถูกตัด, pending promotion เป็น false, alias ยังชี้ Primary และ health/readiness ตอบ 200 |

ช่วงเวลาที่บันทึกวัดระหว่างเหตุการณ์ควบคุม cutover และการอ่านยืนยัน การตรวจ Production เป็น smoke แบบอ่านอย่างเดียว การทดสอบ writer และ rollback ของ compatible Fallback ใช้ fixture แยกตามขอบเขตด้านบน

หากต้อง rollback ให้ปิด native epoch ที่ใช้งาน ตรวจผลของ cutoff และรายการค้าง ย้าย canonical ไป compatible Fallback ที่ตรวจไว้ ยืนยัน alias แล้วเปิด epoch ถัดไปด้วย writer ของ Fallback เท่านั้น แผนนี้เก็บ compatibility migrations ไว้และใช้ Fallback ของ `6e7565704f3650470888e347bc3589adbe2437fd`. [Release verifier](docs/release-verification.md)

Canonical smoke เวลา 22:48:38 ICT เปิด `/project-review` ได้ HTTP 200 และการเรียก `/api/project-review` แบบไม่ลงชื่อเข้าใช้ได้ HTTP 401 `UNAUTHENTICATED` ตามนโยบายสิทธิ์ หลักฐานอยู่ใน `production-cutover-operation/project-review-canonical-smoke-c9da2510.json`.

Vercel logs ของ immutable Primary พบ 0 รายการตามตัวกรอง `level:(error OR fatal)` ช่วง 22:04:29–22:26:02 ICT และของ legacy ก่อน cutoff พบ 0 รายการช่วง 21:35:00–21:46:30 ICT หลักฐานอยู่ใน `production-cutover-operation/post-release-runtime-levels-c9da2510.json`.

GitHub `main` fast-forward จาก `70419ec` ถึง exact Primary `4e5e98e` แล้ว Main Verify รอบหลัง fast-forward มี E2E ผ่าน 206 รายการและไม่ผ่าน 1 รายการใน CSV import การซ้อมบน Native Next ตรง SHA ยืนยันว่า test เริ่ม concurrent update ก่อนจบ preview ได้ เมื่อรอ preview พร้อม ระบบปฏิเสธ import ด้วย HTTP 409 และคงข้อมูลใหม่ไว้ ชุดทดสอบ CSV และ import recovery หลังแก้ลำดับผ่านในเครื่อง 16/16. [Main Verify](https://github.com/sornar/pm-workspace/actions/runs/48576261943)

### Release gates

| Gate | สถานะล่าสุด | หลักฐาน |
| --- | --- | --- |
| G1 Functional | PASS | Hosted preflight v5 ตรวจ signed candidate-bound scope และ automated acceptance จาก scoped e23 R3 ทั้ง 5 lanes |
| G2 Engineering | PASS | Hosted 8 checks, Windows Native E2E 207/207, serial PostgreSQL 118/118 และ automated BAU Preview + Confirm และ recovery ผ่าน |
| G3 Security and data | PASS | Hosted preflight v5 ตรวจ signed authorization และ data-integrity evidence ตามขอบเขต R3 รวม TLS startup bindings, privilege metadata, native receipt accounting และการคืนสิทธิ์. Active retained-write denial ยังเป็น `NOT_RUN` ใน Hosted R3 |
| G4 UX and compatibility | PASS | Hosted preflight v5 ตรวจ exact automated evidence สำหรับ desktop/mobile, TH/EN, accessibility และ performance |
| G5 Deployment | PASS | Official preflight รอบต่อเนื่องเวลา 21:33:18 ICT ยอมรับ signed observations 31 รายการและได้ `readyToPromote=true` หลัง cutover ตัวตรวจโหมด enforce ยอมรับหลักฐานรวม 34 รายการและได้ `releaseReady=true` |
| G6 Cost | PASS ณ การตรวจ 21:27–21:30 ICT | Fresh dashboards ยืนยัน GitHub Free, Vercel Hobby และ Supabase Free ค่าใช้จ่ายเพิ่ม USD 0 และ ARSA API 0 requests หลักฐานใช้ได้ถึง 23:00 ICT วันที่ 10 ธันวาคม. [Resource budget](RESOURCE_BUDGET.md) |

Official live report `production-cutover-operation/production-official-verified-c9da2510.json` มี SHA-256 `306e40902f43f580489d5369765af1853e9640d4f0b90b5715ea6aaca80082bb` หลักฐาน cutover เพิ่มเติมอยู่ใน `production-routing-c9da2510-primary.json`, `post-open-database-c9da2510.json`, `post-promote-live-source-c9da2510.json`, `post-promote-smoke-c9da2510.json` และ `post-promote-alias-c9da2510.json` ในโฟลเดอร์เดียวกัน ผลคืน auto-assignment อยู่ใน `production-g5-preparation/production-assignment-window-c9da2510.json`. [Backlog](BACKLOG.md) · [Release verifier](docs/release-verification.md)

หลักฐานอยู่ใน workspace `.data/smartkpi-cicd-20261209/`. ผล R3 อยู่ใน `r3/e23-r2-business-authorized-primary-proof.json`, `r3/e23-r2-writer-clean-fallback.json`, `r3/e23-r2-retained-observation-result.json` และ `r3/restoration-20261210.json`. Pre-cutover canonical และ signed continuation อยู่ใน `production-cutover-operation/production-continuation-assignment-c9da2510.json` และ `production-cutover-operation/production-window-continuation-c9da2510.json`. Immutable Production proofs อยู่ใน `production-g5-preparation/production-stage-c9da2510-primary-readback.json` และ `production-g5-preparation/production-stage-c9da2510-fallback-readback.json`. ผล migration ที่เจ็ดอยู่ใน `production-g5-preparation/production-migration-step-7-c9da2510-verified.json` ผล preflight รอบเดิมและรอบต่อเนื่องอยู่ใน `production-cutover-operation/production-official-preflight-c9da2510.json` และ `production-cutover-operation/production-continuation-official-preflight-c9da2510.json` ผลหก startup checks อยู่ใน `production-cutover-operation/continuity-readback-c9da2510.json`

ผล Windows อยู่ใน `g5-primary-4e5e98e-full.result.json` และ `g5-primary-4e5e98e-postgres-serial-evidence/result.json`. ผล loopback อยู่ใน `e23-clean-fallback-local-4e5e98e/clean-classic-fallback-4e5e98e.json`. ผล verifier ก่อน R3 อยู่ใน `qa-g5-pair-20261210/local-only-preflight-4e5e98e-v4.json` และ `qa-g5-pair-20261210/release-gate-ledger-4e5e98e-v4.json`

## 9 ธันวาคม 2026

**Production HOLD** สำหรับการเปลี่ยนรุ่น หน้า Production ตอบ health และ readiness เป็น HTTP 200 ในการอ่านตรวจ baseline

- Production alias `smartkpi.vercel.app` ชี้ไปที่ Vercel deployment `dpl_6QutUBck3WTrD7HS1SXnUpMswrgB` ซึ่งสร้างเมื่อ 2 ธันวาคม 2026
- Candidate 2.1.0 บน branch `sornar/dev/release/smartkpi-20261209` ต่อยอดจาก `45c99557e23a3f69289be141fb4e3571dd6f64f0` โดยใช้ Weekly Project Review และตัวตรวจ release หลักเดิม
- Candidate ฐานมี GitHub Actions success ใน runs [47650700348](https://github.com/sornar/pm-workspace/actions/runs/47650700348) และ [47650700321](https://github.com/sornar/pm-workspace/actions/runs/47650700321) หลักฐานนี้ผูกกับ candidate ฐาน
- Verify ของ 2.1.0 รอบแรกหยุดที่เพดานงาน 25 นาทีหลัง PostgreSQL และ CSV repeat ผ่าน รอบถัดไปใช้เพดาน 35 นาทีพร้อม checks เดิม [GitHub Actions run 48311846632](https://github.com/sornar/pm-workspace/actions/runs/48311846632)
- รอบถัดมายืนยันว่า KPI Period browser assertions ผ่านแล้ว แต่ PostgreSQL fixture cleanup ใช้ forced drop ขณะที่ backend ยังปิดไม่เสร็จ แก้ให้รอ session ของ fixture ปิดครบก่อน drop [GitHub Actions run 48317134843](https://github.com/sornar/pm-workspace/actions/runs/48317134843)
- Protected Preview ฐาน `dpl_4VbLXmkv3rTUhDTKK9jKyY7bbNLS` ยังได้ผล role acceptance 0/5 ตาม checkpoint 7 ธันวาคม การทดสอบบน e23 รอบใหม่ต้องใช้หน้าต่างสิทธิ์ทดสอบที่ยืนยันกับผู้ใช้ก่อนเปลี่ยน role หรือ grant
- G3/G5 ยังต้องมีผลทดสอบบทบาทบน Preview และหลักฐานผูก deployment กับ writer controls, drain และ rollback ที่ใช้กับ candidate จริง

| Gate | สิ่งที่ต้องตรวจสำหรับ release branch |
| --- | --- |
| G1 | Automated acceptance ของ flow งานและ business rules |
| G2 | Unit, Classic KPI, lint, typecheck, build, PostgreSQL, CSV repeat และ browser E2E |
| G3 | Dependency audit, ขอบเขตสิทธิ์, RLS, secrets และ data integrity |
| G4 | Desktop/mobile, TH/EN, accessibility และ performance |
| G5 | Exact hosted run, protected Preview, artifact, compatibility, rollback และ canonical smoke หลัง promote |
| G6 | สถานะแผนและโควตาปัจจุบันใน [Resource budget](RESOURCE_BUDGET.md) พร้อม signed, candidate-bound evidence |

ใช้ [release verifier](docs/release-verification.md) สำหรับตรวจ preflight และปิด release record เมื่อ health, canonical alias และ source ตรงกับ deployment ที่ promote แล้ว
