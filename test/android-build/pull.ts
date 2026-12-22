/**
 * Runs the built `i1n pull` against a fake server on a copy of the Android
 * project next to this file, so that CI can compile the result with Gradle.
 *
 *   bun test/android-build/pull.ts <output-dir>
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// Every language code the server supports
const CODES = `en_us en_gb es_es es_ar es_mx es_co es_cl es_pe es_ve es_uy es_py es_bo es_ec es_cr
es_pa es_gt es_hn es_ni es_sv es_do es_cu es_pr fr_fr fr_ca fr_be fr_ch de_de de_at de_ch it_it
it_ch pt_pt pt_br nl_nl nl_be sv_se no_no da_dk fi_fi pl_pl cs_cz sk_sk hu_hu ro_ro bg_bg hr_hr
sr_rs sl_si et_ee lv_lv lt_lt el_gr tr_tr ru_ru uk_ua be_by kk_kz uz_uz ky_kg tg_tj tk_tm hy_am
az_az ka_ge zh_cn zh_tw zh_hk zh_mo zh_sg ja_jp ko_kr ko_kp vi_vn th_th km_kh lo_la ms_my id_id
tl_ph ms_bn hi_in ur_pk bn_bd si_lk ne_np dz_bt dv_mv fa_af fa_ir ar_iq ar_sa ar_ae ar_qa ar_kw
ar_bh ar_om ar_ye ar_jo ar_lb ar_sy he_il ar_ps ar_eg ar_ly ar_tn ar_dz ar_ma ar_sd en_ss am_et
ti_er ar_dj so_so sw_ke sw_ug sw_tz rw_rw rn_bi mg_mg en_mu en_sc ar_km af_za af_na en_bw en_zw
en_zm en_mw pt_mz pt_ao fr_cd fr_cg fr_cf fr_td fr_cm es_gq fr_ga pt_st en_ng fr_ne fr_bf fr_ml
fr_sn en_gm pt_gw fr_gn en_sl en_lr fr_ci en_gh fr_tg fr_bj en_au en_nz en_fj en_pg en_sb en_vu
fr_nc fr_pf en_ws en_to en_ki en_tv en_nr en_pw en_fm en_mh en_ca en_bz en_jm fr_ht en_vi en_ag
nl_aw en_bs en_bb en_gy nl_sr en_tt`.split(/\s+/);

const same = (value: string) => Object.fromEntries(CODES.map((code) => [code, value]));
const wordings = [
  ["hello", "It's \"here\" & <ready>"],
  ["at", "@you"],
  ["brand", "Acme"],
  ["messages_one", "%d message"],
  ["messages_other", "%d messages"],
  ["added_by_pull", "New"],
].map(([key, value]) => ({ key, namespace: "strings", value_json: same(value) }));

const out = path.resolve(process.argv[2]);
fs.cpSync(path.join(import.meta.dir, "project"), out, { recursive: true });
fs.writeFileSync(
  path.join(out, "i1n.config.json"),
  JSON.stringify({
    apiKey: "i1n_invented_ci_key",
    projectId: "00000000-0000-4000-8000-000000000000",
    localesDir: "app/src/main/res",
    sourceLocale: "en_us",
    format: "android-xml",
    framework: "android",
  }),
);

const server = Bun.serve({
  port: 0,
  fetch: () =>
    Response.json({ wordings, languages: CODES.map((code) => ({ code, name: code })) }),
});

const cli = path.resolve(import.meta.dir, "../../dist/cli.js");
const child = spawn("node", [cli, "pull"], {
  cwd: out,
  stdio: "inherit",
  env: { ...process.env, I1N_SUPABASE_URL: `http://127.0.0.1:${server.port}` },
});
const exitCode = await new Promise<number>((done) => child.on("close", (code) => done(code ?? 1)));
server.stop(true);

const folders = fs
  .readdirSync(path.join(out, "app/src/main/res"))
  .filter((name) => name.startsWith("values"));
console.log(`${folders.length} values folders: ${folders.sort().join(" ")}`);
// values/ for the source language plus one folder for each of the others
if (exitCode !== 0 || folders.length !== CODES.length) {
  console.error(`Expected ${CODES.length} folders (exit code ${exitCode})`);
  process.exit(1);
}
