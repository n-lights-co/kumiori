/**
 * pdfLibPools — pdf-lib の名前 (PDFName) と参照 (PDFRef) のプールを、弱い参照で持つものに替える。
 *
 * pdf-lib は、PDFName.of・PDFRef.of で作った名前と参照を、モジュールの大域の Map (core/objects/PDFName.js・PDFRef.js の pool) に
 * 強い参照で入れて、消さない。外から来た PDF (PDF の画像・検査で読む PDF) を読むと、その中の名前と参照 (番号) がみな入るので、
 * 番号や名前の違う PDF を 1 つのプロセスで読むたびに、文書を捨てた後もメモリが戻らずに増え続ける。
 * ここでは、PDFName.of・PDFRef.of を、弱い参照 (WeakRef。ECMAScript 2021 §26.1) で持つものに替える (出力の名前のプール
 * (pdfObjects.ts の namePool) と同じ考え)。生きている間は同じ名前・同じ番号は同じオブジェクトなので、pdf-lib が名前と参照を Map の鍵にして
 * === で引くこと (PDFDict・PDFContext の indirectObjects) は変わらない。
 *
 * - pdf-lib のプールは公開されていないので、1 度だけ、Map.prototype.get を短く包んで、PDFName.of・PDFRef.of がプールを引く所で
 *   プールの Map を見つける。見つけた時点でプールにあるもの (pdf-lib の読み込みのときに作る PDFName.Type などの定数。数は決まっている) は
 *   そのまま強く持ち、それより後に作るものは、作った直後に pdf-lib のプールから抜いて、弱いプールに入れる
 * - プールを見つけられない (pdf-lib の作りが変わった) ときや、WeakRef・FinalizationRegistry の無い環境では、替えずにそのままにする
 */
import { PDFName, PDFRef } from 'pdf-lib';

let installed = false;
/** 見つけた pdf-lib のプールと、弱いプール (試験で数を見る) */
let pools: { names: Map<string, unknown>; refs: Map<string, unknown>; weakNames: WeakPool<PDFName>; weakRefs: WeakPool<PDFRef> } | undefined;

/** fn を呼ぶ間に、鍵 key で get を呼ばれた Map を返す (pdf-lib の非公開のプールを見つける) */
function findPool(key: string, fn: () => void): Map<string, unknown> | undefined {
  const proto = Map.prototype;
  const get = proto.get;
  let found: Map<string, unknown> | undefined;
  proto.get = function (this: Map<unknown, unknown>, k: unknown) {
    if (k === key && found === undefined) found = this as Map<string, unknown>;
    return get.call(this, k);
  };
  try {
    fn();
  } finally {
    proto.get = get;
  }
  return found;
}

/**
 * 弱い参照のプール。消えたものの項は、FinalizationRegistry (ECMAScript 2021 §26.2) の知らせで抜く
 * (知らせはイベントループが回ってから来る。それまでの項は、消えたものとして作り直す)
 */
class WeakPool<T extends object> {
  private readonly map = new Map<string, WeakRef<T>>();
  private readonly gone = new FinalizationRegistry<string>((key) => {
    if (this.map.get(key)?.deref() === undefined) this.map.delete(key);
  });
  constructor(private readonly strong: Map<string, unknown>) {}
  /** key のもの。無ければ make で作り (pdf-lib の of。強いプールに入る)、強いプールから抜いて、弱く持つ */
  get(key: string, make: () => T): T {
    const s = this.strong.get(key);
    if (s !== undefined) return s as T;
    let o = this.map.get(key)?.deref();
    if (o === undefined) {
      o = make();
      this.strong.delete(key);
      this.map.set(key, new WeakRef(o));
      this.gone.register(o, key);
    }
    return o;
  }
  /** 項の数 (消えたもので、まだ知らせの来ていないものも数える) */
  get size(): number {
    return this.map.size;
  }
}

/** pdf-lib の PDFName.of の鍵 (#XX の 16 進 (大文字だけ) を解いた名前。core/objects/PDFName.js の decodeName と同じ) */
const nameKey = (name: string) => (!name.includes('#') ? name : name.replace(/#([\dABCDEF]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))));

/** pdf-lib の名前と参照のプールを、弱い参照で持つものに替える (2 度目からは何もしない)。pdf-lib で PDF を読む前に呼ぶ */
export function useWeakPdfLibPools(): void {
  if (installed) return;
  installed = true;
  if (typeof WeakRef !== 'function' || typeof FinalizationRegistry !== 'function') return;
  const nameOf = PDFName.of.bind(PDFName);
  const refOf = PDFRef.of.bind(PDFRef);
  // プールに無い鍵で 1 度引き、引いた Map を見つける (作ったものは抜く)
  const nameProbe = '\u0001kumiori-pool-probe';
  const refProbe = [2147483646, 65534] as const;
  const refProbeKey = `${refProbe[0]} ${refProbe[1]} R`;
  const names = findPool(nameProbe, () => nameOf(nameProbe));
  const refs = findPool(refProbeKey, () => refOf(refProbe[0], refProbe[1]));
  names?.delete(nameProbe);
  refs?.delete(refProbeKey);
  if (!names || !refs) return;
  const weakNames = new WeakPool<PDFName>(names);
  const weakRefs = new WeakPool<PDFRef>(refs);
  pools = { names, refs, weakNames, weakRefs };
  PDFName.of = (name: string) => weakNames.get(nameKey(name), () => nameOf(name));
  PDFRef.of = (objectNumber: number, generationNumber = 0) => weakRefs.get(`${objectNumber} ${generationNumber} R`, () => refOf(objectNumber, generationNumber));
}

/** 試験用: pdf-lib の (強い参照の) プールと、弱いプールの項の数。弱いプールに替えていなければ undefined */
export function pdfLibPoolSizes(): { names: number; refs: number; weakNames: number; weakRefs: number } | undefined {
  return pools && { names: pools.names.size, refs: pools.refs.size, weakNames: pools.weakNames.size, weakRefs: pools.weakRefs.size };
}
