/** draw.io の図の選択肢 (TypesetOptions.drawio) */


/**
 * 図形ライブラリの登録所 (DrawioOptions.provideStencils が返すもの。createDrawioStencilRegistry で作る)。
 * 公開するのは、作った後に足す add・addImage だけ (中の作りは版の間で変わることがある)
 *
 * 実験的: 1.0 の後も minor のバージョンで変わることがあります。
 * @experimental
 */
export interface DrawioStencilRegistry {
  /**
   * ライブラリの XML・stencils.min.js・.svg の画像の文字列を読んで足す (name はファイルの名前)。読めた形・ライブラリ・画像の数を返す (0 なら、図形ライブラリと読めない)
   */
  add(text: string, name?: string): number;
  /** 画像を足す (PNG・JPEG・SVG だけ。中身で見分ける)。key: 配布物の中の道 (img/…)・http(s) の URL・ファイルの名前。足せなければ false */
  addImage(key: string, bytes: Uint8Array): boolean;
}

/**
 * ファイルの中身
 *
 * 実験的: 1.0 の後も minor のバージョンで変わることがあります。
 * @experimental
 */
export type DrawioFileData = Uint8Array | ArrayBuffer | string;

/**
 * ファイル (名前と中身。中身は、要るときに呼ぶ関数でもよい)
 *
 * 実験的: 1.0 の後も minor のバージョンで変わることがあります。
 * @experimental
 */
export interface DrawioFile {
  /** ファイルの名前 (js/stencils.min.js・ライブラリの XML・配布物の画像のファイル名など) */
  name: string;
  /** 中身か、中身を返す関数 (使うときだけ呼ぶ) */
  data: DrawioFileData | (() => Promise<DrawioFileData>);
}

/**
 * 配布物のファイルを取る関数 (fetchStencils に渡す。手元に覚えておくときに使う)。
 * path: 配布物 (draw.io の webapp) の中の道。図形ライブラリは "js/stencils.min.js"、画像は "img/lib/sap/<名前>.svg" など。
 * url: 既定の取り先 (版を決めた draw.io の公開のリポジトリ)。fetch: Kumiori の取る道具 (大きさの上限・時限・転送の守りは本体と同じ)
 *
 * 実験的: 1.0 の後も minor のバージョンで変わることがあります。
 * @experimental
 */
export type DrawioStencilFetcher = (path: string, ctx: { url: string; fetch: (url: string) => Promise<Uint8Array | undefined> }) => Promise<DrawioFileData | undefined>;

/**
 * draw.io (diagrams.net) の図のファイル (.drawio・.dio) の選択肢 (TypesetOptions.drawio)
 *
 * 実験的: 1.0 の後も minor のバージョンで変わることがあります。
 * @experimental
 */
export interface DrawioOptions {
  /**
   * 図形ライブラリのファイル: draw.io の配布物の js/stencils.min.js (draw.io のすべてのライブラリ) か、ライブラリの XML (<shapes name="mxgraph.…">)。
   * 名前が .svg・.png・.jpg のファイルは、draw.io の配布物の画像 (SAP のアイコンの中の画像 img/lib/sap/<名前>.svg・クリップアート
   * img/lib/clip_art/…png など) として、ファイルの名前で引く。
   * Kumiori は図形ライブラリを持たない (draw.io の図形ライブラリには、利用の条件 (draw.io の stencils/LICENSE) がある)
   */
  stencils?: DrawioFile[];
  /**
   * 図が使う図形ライブラリ・配布物の画像が stencils に無いとき、draw.io の配布物からネットワークで取るか。既定 false (取らない。
   * 描けない形は文字だけ描いて警告する)。true なら、版を決めた draw.io の公開のリポジトリから (図形ライブラリは stencils.min.js。約 6.6MB)、
   * 文字列なら、その URL の stencils.min.js と、同じ場所の下の画像 (…/js/stencils.min.js に対して …/img/lib/…) から取る
   * (文字列は非推奨。警告 api/deprecated-option を出す。true と stencilsUrl で同じことを書く。次の minor のバージョンで外す)。
   * 関数なら、要るときに配布物の中の道を渡して呼ぶ (取り先は stencilsUrl か、文字列の fetchStencils)。
   * 取ったものは、同じ URL について、プロセス・画面の中で使い回す。
   * 既定の取り先 (版を決めたタグの URL) から取ったもの (関数が既定の取り先の URL で返したものも) は、中身の SHA-256 を、その版の一覧と
   * 照らし、合わないもの・一覧に無いものは使わずに警告する (タグは付け替えられるため)。取り先を決めたとき (文字列・stencilsUrl) は照らさない
   */
  fetchStencils?: boolean | string | DrawioStencilFetcher;
  /** 取り先の stencils.min.js の URL (fetchStencils が true か関数のとき。無ければ、版を決めた draw.io の公開のリポジトリ) */
  stencilsUrl?: string;
  /**
   * 図形ライブラリの登録所を、組版の外で持つとき (要るライブラリ・画像だけを、利用者の決めた所から取って足すときなど)。
   * 足りないライブラリの名前 (aws4 など) と配布物の画像の道を渡して呼ぶ。登録所を返せば、それで描き直す。
   * 登録所は createDrawioStencilRegistry で作り、足りないものを add・addImage で足して返す (同じ登録所を返し続けてよい)。
   * これを渡すと、stencils・fetchStencils は使わない
   */
  provideStencils?: (libraries: string[], images: string[]) => Promise<DrawioStencilRegistry | undefined>;
}
