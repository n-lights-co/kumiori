/**
 * 既定のフォント (fontMapping.ts の FONT_SPECS・地域のフォントなど) を取得する URL ごとの、中身の SHA-256 (16 進)。
 * Node のフォントの読み込み (nodeFonts.ts の localFont) が、キャッシュのファイルと取得したものを、この値と照らす
 * (ほかの利用者も書けるディレクトリをキャッシュにしたとき、先に置かれた別のファイルを既定のフォントとして使わないように)。
 * URL はバージョンの付いた Google Fonts の配信の URL で、中身は変わらない。URL を変えたら、取得し直してこの表も直す
 * (test/fontDigests.test.ts が、表に無い URL を落とす)。2026-11-30 に取得して数えた (Noto Sans Math は 2026-12-17)
 */
export const FONT_SHA256: Readonly<Record<string, string>> = {
  'https://fonts.gstatic.com/s/arimo/v36/P5sdzZCDf9_T_10c3i9MeUcyat4iJY-ERBrE.ttf': 'a442dfa53860966c8a895ada31313f0bc3e0e3a821b1e0ec032e8cfe6524fc1c',
  'https://fonts.gstatic.com/s/arimo/v36/P5sdzZCDf9_T_10c3i9MeUcyat4iJY9jQxrE.ttf': 'cd9567cc96a376549a10a0812b72753839b00f56fc775bf18b5f04acfd06a53f',
  'https://fonts.gstatic.com/s/arimo/v36/P5sfzZCDf9_T_3cV7NCUECyoxNk37cxsBw.ttf': 'e5717ff6c2063b0e596176ddad929b0a98a6d8db694f43a8ba26c99675625b67',
  'https://fonts.gstatic.com/s/arimo/v36/P5sfzZCDf9_T_3cV7NCUECyoxNk3CstsBw.ttf': '22261f10e78d5e16e5ae305cc6f4a0c5ca24a4b1f0e14d3eec5750fb57877a5a',
  'https://fonts.gstatic.com/s/cousine/v31/d6lIkaiiRdih4SpPzSM.ttf': '5bf551795cdae6f1c6e0d07a27b2df68d10542cd588eaea0758134f4154ed1fb',
  'https://fonts.gstatic.com/s/cousine/v31/d6lKkaiiRdih4SpP_SEvyQ.ttf': '66e1e2f38c59c95e4302da1c045e5e1704861f4bf7f45078fde53ef2ea849302',
  'https://fonts.gstatic.com/s/cousine/v31/d6lNkaiiRdih4SpP9Z8K6T4.ttf': '8dfbca60ef5ae7e79789f6c040525b924c1fa95b80026112e17f0999caef343a',
  'https://fonts.gstatic.com/s/cousine/v31/d6lPkaiiRdih4SpP_SEXdTvM1w.ttf': 'b7e513d54ae6a430f36ef5f1de6056f1bd089ee0b668cebb365899a445ecddf4',
  'https://fonts.gstatic.com/s/notoemoji/v65/bMrnmSyK7YY-MEu6aWjPDs-ar6uWaGWuob-r0jwv.ttf': '988621dc5c9a75eb6144f28faae30317a8e3421b68b28740747b3d739e2326b8',
  'https://fonts.gstatic.com/s/notosanshk/v36/nKKF-GM_FYFRJvXzVXaAPe97P1KHynJFP716qHB--oU.ttf': '7d5b9b82615fc05dc6f5b1a55686a8a9a56d7c439ada87152ec7b9be3c75d45b',
  'https://fonts.gstatic.com/s/notosanshk/v36/nKKF-GM_FYFRJvXzVXaAPe97P1KHynJFP716qJd5-oU.ttf': '134317005ab911ff8a8e2f961c5a25dfadfaa1c5092c830d3d8f94a598a1e241',
  'https://fonts.gstatic.com/s/notosansjp/v57/-F6jfjtqLzI2JPCgQBnw7HFyzSD-AsregP8VFBEj75s.ttf': 'f037d714109f22d57ce75fd9a6b9d23439c903061fb11106c070b2dcc03f2021',
  'https://fonts.gstatic.com/s/notosansjp/v57/-F6jfjtqLzI2JPCgQBnw7HFyzSD-AsregP8VFPYk75s.ttf': '59bb5d2915bba3a256950116e7a48a810bd8cde63793d5111b9e5726eec1e799',
  'https://fonts.gstatic.com/s/notosanskr/v40/PbyxFmXiEBPT4ITbgNA5Cgms3VYcOA-vvnIzzg01eLQ.ttf': '7c81aeacbc15d1a18de6928dddf66cf272fa1dcc401715cfd8325def9390533f',
  'https://fonts.gstatic.com/s/notosanskr/v40/PbyxFmXiEBPT4ITbgNA5Cgms3VYcOA-vvnIzzuoyeLQ.ttf': '84e2b8acadd0a01af9f0de6b0a2d29117fb5b0eabd7c2f8353d9d2da0461d5fa',
  'https://fonts.gstatic.com/s/notosansmath/v19/7Aump_cpkSecTWaHRlH2hyV5UHkG.ttf': '3cbaf44af13f592bc7f7172a50edab4c73ac2f3d19af2d697a01ebd3288e322d',
  'https://fonts.gstatic.com/s/notosanssc/v41/k3kCo84MPvpLmixcA63oeAL7Iqp5IZJF9bmaG9_FnYw.ttf': '450625c8d46ab3df97b7904ded955ec2746d17ec76740cb1e91d1ba63a0f89af',
  'https://fonts.gstatic.com/s/notosanssc/v41/k3kCo84MPvpLmixcA63oeAL7Iqp5IZJF9bmaGzjCnYw.ttf': '0066a522a1ac007c1d72bc4fccb114f80ff7294641c78cead9715bd14d43b9ea',
  'https://fonts.gstatic.com/s/notosanssymbols2/v25/I_uyMoGduATTei9eI8daxVHDyfisHr71ypM.ttf': 'f56f4b90e7653ee69d88593c337bd9bb3cad6e4c0d1b4ef55bf0424ec8cc7c95',
  'https://fonts.gstatic.com/s/notosanstc/v40/-nFuOG829Oofr2wohFbTp9ifNAn722rq0MXz70e1_Co.ttf': '33e8464f3432fd9eba5fa6ff74f5fb9ee612cad703877bd71c36e6f167c0a7e3',
  'https://fonts.gstatic.com/s/notosanstc/v40/-nFuOG829Oofr2wohFbTp9ifNAn722rq0MXz76Cy_Co.ttf': '619662a0583f38311e92666927e5edbfd30f2a1fbe8593685660bd11bdd46a10',
  'https://fonts.gstatic.com/s/notoserifhk/v13/BngdUXBETWXI6LwlBZGcqL-B_KuJFcgfwP_9RMd-K2Rm.ttf': '16cbc5633c50b37b87a1510a57dc080c5e087891043c3c1018bc26d4a6c0f737',
  'https://fonts.gstatic.com/s/notoserifhk/v13/BngdUXBETWXI6LwlBZGcqL-B_KuJFcgfwP_9RMeZLGRm.ttf': 'b14729ec38c9a666c88cbdb3af318bf943cd80204db8de5a48051ae2faaee5a4',
  'https://fonts.gstatic.com/s/notoserifjp/v34/xn71YHs72GKoTvER4Gn3b5eMRtWGkp6o7MjQ2bwxOubA.ttf': '11bb8d2b5e3589d9d4ca0de2c3c4d98cf5ef16cc2b7ee4f257d489e7b214eaf6',
  'https://fonts.gstatic.com/s/notoserifjp/v34/xn71YHs72GKoTvER4Gn3b5eMRtWGkp6o7MjQ2bzWPebA.ttf': '7259dd476d2f56504d5a55e9eab4a87cdf21b5aa708c17648c9224abd3f0aed1',
  'https://fonts.gstatic.com/s/notoserifkr/v32/3JnoSDn90Gmq2mr3blnHaTZXbOtLJDvui3JOncgBf852.ttf': '86cf53e1f809e8e8c3f15bc169fdb3ee984c870671ccac7ce477dc6cda7d7c10',
  'https://fonts.gstatic.com/s/notoserifkr/v32/3JnoSDn90Gmq2mr3blnHaTZXbOtLJDvui3JOncjmeM52.ttf': '659a979987ffbf8987fa4e4ce26a3bdcdb37873f492d414fb858e13a58abea7c',
  'https://fonts.gstatic.com/s/notoserifsc/v36/H4cyBXePl9DZ0Xe7gG9cyOj7uK2-n-D2rd4FY7RlrCWv.ttf': '478964fe127eb4503248b057f675bbb26c67b2adf6a78643ff52549d28e0a3e9',
  'https://fonts.gstatic.com/s/notoserifsc/v36/H4cyBXePl9DZ0Xe7gG9cyOj7uK2-n-D2rd4FY7SCqyWv.ttf': 'a513b97fa1503422d78ee1f40415db736926e2d0d8d99701bdcede8cf6f6058e',
  'https://fonts.gstatic.com/s/notoseriftc/v37/XLYzIZb5bJNDGYxLBibeHZ0BnHwmuanx8cUaGX-9N-pD.ttf': '3e2b71256bf380d8aaf7b7fee13aa7690b3f20326dc8815a4e6beead3f1a23e1',
  'https://fonts.gstatic.com/s/notoseriftc/v37/XLYzIZb5bJNDGYxLBibeHZ0BnHwmuanx8cUaGX9aMOpD.ttf': '2aa67c20b8cc8b929cc2ace9c0896cee033abbdfe11fe65306a5caede1cdc6ac',
  'https://fonts.gstatic.com/s/stixtwomath/v12/pONg1hwwL_6M9EkZySr_yteUi1o.ttf': 'e8ececec9092ad9259355beba48de49e0729d4ffd0cd13ec9b08de38ba5d82bd',
  'https://fonts.gstatic.com/s/tinos/v26/buE1poGnedXvwj1AW0Fp.ttf': '6ce81af2cbe9244156ee0399ae1c2e029f99ed3e64d4a0d49f5d4c59a715d743',
  'https://fonts.gstatic.com/s/tinos/v26/buE2poGnedXvwjX-fmE.ttf': '129bc194acf669456c93f8fbd9786504b85bf7516cb683567e6f4396f75e2918',
  'https://fonts.gstatic.com/s/tinos/v26/buE4poGnedXvwgX8.ttf': 'e30f146a85623eff54453d733e5e5102fee69f07584d8ea074175a9732028be6',
  'https://fonts.gstatic.com/s/tinos/v26/buEzpoGnedXvwjX-Rt1s0Co.ttf': 'c2a4ece0ff91caf9c053a6367981e507ecca81cc48285fdae7df1f780f828380',
};
