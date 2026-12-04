/** draw.io の図の選択肢 (TypesetOptions.drawio) */


/**
 * 図形ライブラリのレジストリ (DrawioOptions.provideStencils が返すもの。createDrawioStencilRegistry で作る)。
 * 公開するのは、作った後に追加する add・addImage だけ (中の作りはバージョンの間で変わることがある)
 *
 * 実験的: 1.0 の後も minor のバージョンで変わることがあります。
 * @experimental
 */
export interface DrawioStencilRegistry {
  /**
   * ライブラリの XML・stencils.min.js・.svg の画像の文字列を読んで追加する (name はファイルの名前)。読めた形・ライブラリ・画像の数を返す (0 なら、図形ライブラリと読めない)
   */
  add(text: string, name?: string): number;
  /** 画像を追加する (PNG・JPEG・SVG だけ。中身で見分ける)。key: 配布物の中のパス (img/…)・http(s) の URL・ファイルの名前。追加できなければ false */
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
 * 配布物のファイルを取得する関数 (fetchStencils に渡す。手元にキャッシュするときに使う)。
 * path: 配布物 (draw.io の webapp) の中のパス。図形ライブラリは "js/stencils.min.js"、画像は "img/lib/sap/<名前>.svg" など。
 * url: 既定の取得先 (バージョンを決めた draw.io の公開のリポジトリ)。fetch: Kumiori の取得のツール (大きさの上限・時限・転送の守りは本体と同じ)
 *
 * 実験的: 1.0 の後も minor のバージョンで変わることがあります。
 * @experimental
 */
export type DrawioStencilFetcher = (path: string, ctx: { url: string; fetch: (url: string) => Promise<Uint8Array | undefined> }) => Promise<DrawioFileData | undefined>;

/**
 * draw.io (diagrams.net) の図のファイル (.drawio・.dio) のオプション (TypesetOptions.drawio)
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
   * 図が使う図形ライブラリ・配布物の画像が stencils に無いとき、draw.io の配布物からネットワークで取得するか。既定 false (取得しない。
   * 描画できない形は文字だけ描画して警告する)。true なら、バージョンを決めた draw.io の公開のリポジトリから (図形ライブラリは stencils.min.js。約 6.6MB)、
   * 文字列なら、その URL の stencils.min.js と、同じ場所の下の画像 (…/js/stencils.min.js に対して …/img/lib/…) から取得する
   * (文字列は非推奨。警告 api/deprecated-option を出す。true と stencilsUrl で同じことを書く。次の minor のバージョンで外す)。
   * 関数なら、要るときに配布物の中のパスを渡して呼ぶ (取得先は stencilsUrl か、文字列の fetchStencils)。
   ** 取得したものは、同じ URL について、プロセス・画面の中で再利用する。
   * 既定の取得先 (バージョンを決めたタグの URL) から取得したもの (関数が既定の取得先の URL で返したものも) は、中身の SHA-256 を、そのバージョンの一覧と
   ** 比較し、合わないもの・一覧に無いものは使わずに警告する (タグは付け替えられるため)。取得先を決めたとき (文字列・stencilsUrl) は比較しない
   */
  fetchStencils?: boolean | string | DrawioStencilFetcher;
  /** 取得先の stencils.min.js の URL (fetchStencils が true か関数のとき。無ければ、バージョンを決めた draw.io の公開のリポジトリ) */
  stencilsUrl?: string;
  /**
   * 図形ライブラリのレジストリを、組版の外で持つとき (要るライブラリ・画像だけを、利用者の決めた所から取得して追加するときなど)。
   * 足りないライブラリの名前 (aws4 など) と配布物の画像のパスを渡して呼ぶ。レジストリを返せば、それで再描画する。
   * レジストリは createDrawioStencilRegistry で作り、足りないものを add・addImage で追加して返す (同じレジストリを返し続けてよい)。
   * これを渡すと、stencils・fetchStencils は使わない
   */
  provideStencils?: (libraries: string[], images: string[]) => Promise<DrawioStencilRegistry | undefined>;
}
