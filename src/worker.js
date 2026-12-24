const NEXON_BASE = "https://open.api.nexon.com/maplestory/v1";

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, x-user-nexon-key"
    }
  });
}

function getKstDateOffset(daysOffset = 0) {
  const kstMs = Date.now() + 9 * 60 * 60 * 1000 + daysOffset * 24 * 60 * 60 * 1000;
  const d = new Date(kstMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function fetchNexon(path, apiKey) {
  const res = await fetch(`${NEXON_BASE}${path}`, {
    headers: {
      "x-nxopen-api-key": apiKey,
      "Accept": "application/json"
    }
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  return { ok: res.ok, status: res.status, body };
}

function mapNexonError(status, body) {
  const code = body?.error?.name || "";
  if (code === "OPENAPI00004" || status === 400) {
    return { status: 404, message: "캐릭터를 찾을 수 없습니다. 닉네임 철자나 대소문자를 확인하거나, 최근 접속 이력이 있는지 확인해 주세요." };
  }
  if (code === "OPENAPI00005" || status === 403) {
    return { status: 403, message: "넥슨 Open API 키가 유효하지 않거나 해당 정보에 대한 권한이 없습니다." };
  }
  if (code === "OPENAPI00007" || status === 429) {
    return { status: 429, message: "일일 API 호출 한도를 초과했습니다. 잠시 후 다시 시도해 주세요." };
  }
  if (status === 503 || code === "OPENAPI00009") {
    return { status: 503, message: "넥슨 Open API 서버 점검 중이거나 데이터 갱신 중입니다. 잠시 후 다시 시도해 주세요." };
  }
  return {
    status: status || 500,
    message: body?.error?.message || "넥슨 API 조회 중 오류가 발생했습니다."
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      return jsonResponse({ ok: true }, 200);
    }

    // 1. Health check
    if (url.pathname === "/api/health") {
      return jsonResponse({
        ok: true,
        version: "2.1.0",
        hasServerKey: Boolean(env.NEXON_API_KEY && env.NEXON_API_KEY.trim().length > 0),
        timestamp: new Date().toISOString()
      });
    }

    // 2. Character lookup proxy: /api/character?name=닉네임
    // Fetches latest basic + yesterday KST basic (for daily EXP gain) + stat + symbol + hexamatrix + hexamatrix-stat + equipment
    if (url.pathname === "/api/character") {
      const name = (url.searchParams.get("name") || "").trim();
      const date = (url.searchParams.get("date") || "").trim();

      if (!name) {
        return jsonResponse({ error: "캐릭터 닉네임을 입력해 주세요." }, 400);
      }

      const userKey = (request.headers.get("x-user-nexon-key") || "").trim();
      const apiKey = (env.NEXON_API_KEY || "").trim() || userKey;

      if (!apiKey) {
        return jsonResponse({
          error: "서버에 NEXON_API_KEY가 아직 등록되지 않았습니다. Cloudflare 설정 > 변수 및 비밀에 비밀(Secret)로 추가해 주세요.",
          code: "MISSING_API_KEY"
        }, 503);
      }

      const idRes = await fetchNexon(`/id?character_name=${encodeURIComponent(name)}`, apiKey);
      if (!idRes.ok || !idRes.body?.ocid) {
        const mapped = mapNexonError(idRes.status, idRes.body);
        return jsonResponse({ error: mapped.message, detail: idRes.body }, mapped.status);
      }

      const ocid = idRes.body.ocid;
      const dateQuery = date ? `&date=${encodeURIComponent(date)}` : "";
      const yesterdayKst = getKstDateOffset(-1);

      const [basicRes, yestRes, statRes, symbolRes, hexaRes, hexaStatRes, equipRes] = await Promise.all([
        fetchNexon(`/character/basic?ocid=${encodeURIComponent(ocid)}${dateQuery}`, apiKey),
        date ? Promise.resolve({ ok: false, body: null }) : fetchNexon(`/character/basic?ocid=${encodeURIComponent(ocid)}&date=${yesterdayKst}`, apiKey),
        fetchNexon(`/character/stat?ocid=${encodeURIComponent(ocid)}${dateQuery}`, apiKey),
        fetchNexon(`/character/symbol-equipment?ocid=${encodeURIComponent(ocid)}${dateQuery}`, apiKey),
        fetchNexon(`/character/hexamatrix?ocid=${encodeURIComponent(ocid)}${dateQuery}`, apiKey),
        fetchNexon(`/character/hexamatrix-stat?ocid=${encodeURIComponent(ocid)}${dateQuery}`, apiKey),
        fetchNexon(`/character/item-equipment?ocid=${encodeURIComponent(ocid)}${dateQuery}`, apiKey)
      ]);

      if (!basicRes.ok) {
        const mapped = mapNexonError(basicRes.status, basicRes.body);
        return jsonResponse({ error: mapped.message, detail: basicRes.body }, mapped.status);
      }

      const basic = basicRes.body || {};
      const yest = (yestRes.ok && yestRes.body && yestRes.body.character_level) ? {
        date: yesterdayKst,
        level: Number(yestRes.body.character_level || 0),
        exp: Number(yestRes.body.character_exp || 0),
        expRate: parseFloat(yestRes.body.character_exp_rate || "0")
      } : null;

      const statList = statRes.ok ? (statRes.body?.final_stat || []) : [];
      const statMap = {};
      for (const s of statList) {
        if (s && s.stat_name) statMap[s.stat_name] = s.stat_value;
      }

      const symbols = symbolRes.ok ? (symbolRes.body?.symbol || []).map((sym) => ({
        name: sym.symbol_name,
        level: sym.symbol_level,
        force: sym.symbol_force,
        icon: sym.symbol_icon
      })) : [];

      const hexaCores = hexaRes.ok ? (hexaRes.body?.character_hexa_core_equipment || []).map((c) => ({
        name: c.hexa_core_name,
        level: Number(c.hexa_core_level || 0),
        type: c.hexa_core_type || ""
      })) : [];

      // Collect HEXA Stat I~IV (supports both current & future slot arrays)
      const hexaStats = [];
      if (hexaStatRes.ok && hexaStatRes.body) {
        const b = hexaStatRes.body;
        const slotKeys = [
          ["I", "character_hexa_stat_core"],
          ["II", "character_hexa_stat_core_2"],
          ["III", "character_hexa_stat_core_3"],
          ["IV", "character_hexa_stat_core_4"]
        ];
        for (const [label, key] of slotKeys) {
          const arr = b[key];
          if (Array.isArray(arr) && arr.length > 0) {
            const st = arr[0];
            if (st && (st.main_stat_name || st.main_stat_level > 0 || st.sub_stat_level_1 > 0 || st.sub_stat_level_2 > 0)) {
              hexaStats.push({
                slot: label,
                mainName: st.main_stat_name || "",
                mainLevel: Number(st.main_stat_level || 0),
                sub1Name: st.sub_stat_name_1 || "",
                sub1Level: Number(st.sub_stat_level_1 || 0),
                sub2Name: st.sub_stat_name_2 || "",
                sub2Level: Number(st.sub_stat_level_2 || 0),
                grade: Number(st.stat_grade || 0)
              });
            }
          }
        }
      }

      const items = equipRes.ok ? (equipRes.body?.item_equipment || []).map((it) => ({
        slot: it.item_equipment_slot || it.item_equipment_part,
        part: it.item_equipment_part,
        name: it.item_name,
        icon: it.item_icon,
        starforce: Number(it.starforce || 0),
        potGrade: it.potential_option_grade || "",
        potOptions: [it.potential_option_1, it.potential_option_2, it.potential_option_3].filter(Boolean),
        addPotGrade: it.additional_potential_option_grade || "",
        addPotOptions: [it.additional_potential_option_1, it.additional_potential_option_2, it.additional_potential_option_3].filter(Boolean)
      })) : [];

      return jsonResponse({
        ok: true,
        fetchedAt: new Date().toISOString(),
        ocid,
        basic: {
          name: basic.character_name || name,
          world: basic.world_name || "",
          className: basic.character_class || "",
          level: Number(basic.character_level || 0),
          exp: Number(basic.character_exp || 0),
          expRate: parseFloat(basic.character_exp_rate || "0"),
          guild: basic.character_guild_name || "",
          image: basic.character_image || "",
          accessFlag: basic.access_flag || "",
          liberationCleared: basic.liberation_quest_clear_flag === "true" || basic.liberation_quest_clear === "1"
        },
        yesterdayBasic: yest,
        stats: {
          combatPower: Number(statMap["전투력"] || 0),
          bossDamage: statMap["보스 몬스터 데미지"] || "0",
          ied: statMap["방어율 무시"] || "0",
          critDamage: statMap["크리티컬 데미지"] || "0",
          dropRate: statMap["아이템 드롭률"] || "0",
          mesoRate: statMap["메소 획득량"] || "0",
          arcaneForce: statMap["아케인포스"] || "0",
          authenticForce: statMap["어센틱포스"] || "0"
        },
        symbols,
        hexaCores,
        hexaStats,
        items
      });
    }

    // 3. Scheduler proxy (PERSONAL API KEY ONLY - NEVER falls back to env.NEXON_API_KEY!)
    if (url.pathname === "/api/scheduler") {
      const name = (url.searchParams.get("name") || "").trim();
      const date = (url.searchParams.get("date") || "").trim();
      const userKey = (request.headers.get("x-user-nexon-key") || "").trim();

      if (!name) {
        return jsonResponse({ error: "캐릭터 닉네임을 입력해 주세요." }, 400);
      }
      if (!userKey) {
        return jsonResponse({
          error: "일일·주간 숙제와 보스 클리어 현황은 계정 개인 정보라 본인 계정의 개인 API 키가 필요합니다. 상단 [API] 버튼에 본인 키를 입력해 주세요.",
          code: "PERSONAL_KEY_REQUIRED"
        }, 401);
      }

      const idRes = await fetchNexon(`/id?character_name=${encodeURIComponent(name)}`, userKey);
      if (!idRes.ok || !idRes.body?.ocid) {
        const mapped = mapNexonError(idRes.status, idRes.body);
        return jsonResponse({ error: mapped.message, detail: idRes.body }, mapped.status);
      }

      const ocid = idRes.body.ocid;
      const dateQuery = date ? `&date=${encodeURIComponent(date)}` : "";
      const schedRes = await fetchNexon(`/scheduler/character-state?ocid=${encodeURIComponent(ocid)}${dateQuery}`, userKey);

      if (!schedRes.ok) {
        if (schedRes.status === 403 || schedRes.status === 400) {
          return jsonResponse({
            error: "입력한 개인 API 키 계정에 속한 캐릭터만 스케줄러를 조회할 수 있습니다. (당일 1회 이상 접속 후 채널 이동/로그아웃 시 반영)",
            code: "SCHEDULER_OWNER_MISMATCH",
            detail: schedRes.body
          }, schedRes.status);
        }
        const mapped = mapNexonError(schedRes.status, schedRes.body);
        return jsonResponse({ error: mapped.message, detail: schedRes.body }, mapped.status);
      }

      return jsonResponse({
        ok: true,
        fetchedAt: new Date().toISOString(),
        name,
        ocid,
        raw: schedRes.body
      });
    }

    // 4. Static assets
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Static assets binding (ASSETS) not found.", { status: 404 });
  }
};
