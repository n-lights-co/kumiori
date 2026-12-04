/**
 * 試験の既定の文の言語を日本語に決める (ライブラリーの既定は実行環境のロケールで決まるので、試験を走らせる機械のロケールに依らないように)。
 * 英語の文を確かめる試験は、lang: 'en' を明示する
 */
import { setMessageLang } from '../src/messages';

setMessageLang('ja');
