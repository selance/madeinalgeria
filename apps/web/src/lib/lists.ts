import type { OffsetPagination, PublicProject } from "@mia/contracts";
import { apiGet, type ServerEnv } from "./api";
import { categoryNameMap } from "./hub";
import { ui, type Locale } from "./i18n";
import type { HubView } from "./hub";

/**
 * Curated lists — editorial pages built on top of the directory.
 *
 * The hubs (category / language / topic) are generated from one field each, so
 * they can only ever say "here are the Python projects". A list answers a
 * question someone actually types: "how do I take card payments in Algeria".
 * That intro paragraph is the only genuinely hand-written prose on the site,
 * and it is what makes these pages rank for intent rather than for a keyword.
 *
 * Each list is defined by a set of repo topics, matched with OR. Topics are a
 * JSON column so the API filters one at a time; the loader fans out and merges,
 * which is cheap because every response is KV-cached upstream.
 */

export interface CuratedList {
  slug: string;
  /** Repo topics, OR-matched. */
  topics: string[];
  en: { title: string; intro: string };
  ar: { title: string; intro: string };
}

export const CURATED_LISTS: CuratedList[] = [
  {
    slug: "algerian-payments",
    topics: ["satim", "cib", "edahabia", "chargily", "payments", "payment-gateway"],
    en: {
      title: "Algerian payment integrations: SATIM, CIB and Edahabia",
      intro:
        "Taking card payments in Algeria means going through SATIM, the interbank network behind CIB and Edahabia cards. There is no Stripe-style drop-in: you integrate against a bank's gateway, handle the redirect flow, and reconcile transactions yourself. The open-source work below is what Algerian developers have already built and published, from thin SDK wrappers to full Laravel and Node integrations. Read the code before you write your own, the edge cases around callback verification and refunds are where most of the time goes.",
    },
    ar: {
      title: "بوابات الدفع الجزائرية: ساتيم، CIB و الذهبية",
      intro:
        "قبول الدفع بالبطاقة في الجزائر يمرّ عبر شبكة ساتيم، وهي الشبكة البنكية التي تقف خلف بطاقتي CIB والذهبية. لا يوجد حلّ جاهز بنمط Stripe: عليك الربط مع بوابة البنك، وإدارة إعادة التوجيه، ومطابقة المعاملات بنفسك. المشاريع مفتوحة المصدر أدناه هي ما بناه ونشره مطوّرون جزائريون فعلاً، من غلافات بسيطة إلى تكاملات كاملة مع Laravel و Node. اطّلع على الكود قبل أن تكتب حلّك الخاص، فالحالات الحدّية في التحقق من الاستجابة وفي الاسترجاع هي ما يستهلك معظم الوقت.",
    },
  },
  {
    slug: "arabic-rtl",
    topics: ["arabic", "rtl", "arabic-nlp", "arabic-language", "tashkeel", "quran"],
    en: {
      title: "Arabic and RTL tooling by Algerian developers",
      intro:
        "Arabic support is rarely a translation problem. It is bidirectional layout, letter shaping, diacritics, fonts with real Arabic coverage, and text processing that does not assume Latin word boundaries. These projects cover that ground: RTL-aware UI work, Arabic NLP and tashkeel, Quranic text handling, and font tooling. Useful whether you are localizing an existing product or starting from an Arabic-first design.",
    },
    ar: {
      title: "أدوات العربية و RTL من مطوّرين جزائريين",
      intro:
        "دعم العربية نادراً ما يكون مسألة ترجمة. إنه تخطيط ثنائي الاتجاه، وتشكيل الحروف، والتشكيل، وخطوط بتغطية عربية حقيقية، ومعالجة نصّ لا تفترض حدود كلمات لاتينية. هذه المشاريع تغطّي ذلك: واجهات تراعي RTL، ومعالجة لغة عربية وتشكيل، ومعالجة النص القرآني، وأدوات خطوط. مفيدة سواء كنت تُعرّب منتجاً قائماً أو تبدأ من تصميم عربي أولاً.",
    },
  },
  {
    slug: "ai-and-llm",
    topics: [
      "machine-learning",
      "deep-learning",
      "ai-agents",
      "langchain",
      "langgraph",
      "llm",
      "mcp",
      "ai-automation",
    ],
    en: {
      title: "AI and LLM projects by Algerian developers",
      intro:
        "The fastest-moving corner of the directory. Agent frameworks, LangChain and LangGraph pipelines, MCP servers, and applied machine-learning work, much of it published in the last year. A good read if you want to see what Algerian engineers are building on top of current models rather than around them.",
    },
    ar: {
      title: "مشاريع الذكاء الاصطناعي والنماذج اللغوية",
      intro:
        "أسرع أقسام الدليل تغيّراً. أطر عمل للوكلاء، وخطوط معالجة بـ LangChain و LangGraph، وخوادم MCP، وأعمال تعلّم آلي تطبيقية، نُشر معظمها خلال العام الأخير. قراءة جيدة إن أردت أن ترى ما يبنيه المهندسون الجزائريون فوق النماذج الحالية لا حولها.",
    },
  },
  {
    slug: "flutter-and-mobile",
    topics: ["flutter", "dart", "android", "ios", "react-native", "kotlin", "jetpack-compose"],
    en: {
      title: "Mobile and Flutter projects by Algerian developers",
      intro:
        "Mobile is where a lot of Algerian product work lands first, because it is what the local market actually uses. Flutter dominates here, with Kotlin and React Native close behind. Below: apps, packages, and UI kits, including several aimed squarely at Algerian users.",
    },
    ar: {
      title: "مشاريع الموبايل و Flutter من مطوّرين جزائريين",
      intro:
        "الموبايل هو أول ما يصل إليه كثير من العمل المنتَج في الجزائر، لأنه ما يستعمله السوق المحلي فعلاً. يهيمن Flutter هنا، يليه Kotlin و React Native. أدناه: تطبيقات وحزم وأطقم واجهات، من بينها عدة مشاريع موجّهة للمستخدم الجزائري مباشرة.",
    },
  },
  {
    slug: "web-and-ecommerce",
    topics: ["ecommerce", "e-commerce", "laravel", "nextjs", "vuejs", "shop", "woocommerce"],
    en: {
      title: "Web and e-commerce projects by Algerian developers",
      intro:
        "Storefronts, admin panels, and the framework work underneath them, Laravel and Next.js mostly. Several of these are built for Algerian commerce specifically: wilaya-aware shipping, local delivery companies, and cash-on-delivery flows that Western e-commerce stacks do not model out of the box.",
    },
    ar: {
      title: "مشاريع الويب والتجارة الإلكترونية",
      intro:
        "متاجر ولوحات تحكّم وما تحتها من أطر عمل، غالباً Laravel و Next.js. عدد منها مبني للتجارة الجزائرية تحديداً: شحن حسب الولاية، وشركات توصيل محلية، ودفع عند الاستلام، وهي أمور لا تنمذجها المنصّات الغربية جاهزةً.",
    },
  },
  {
    slug: "learn-to-code",
    topics: ["tutorial", "education", "learning", "course", "awesome", "roadmap", "algorithms"],
    en: {
      title: "Learning resources built by Algerian developers",
      intro:
        "Tutorials, curated lists, algorithm collections and course material, written and maintained by Algerian developers. A practical starting point if you are learning, and a decent map of what people here teach and care about.",
    },
    ar: {
      title: "مصادر تعلّم من مطوّرين جزائريين",
      intro:
        "دروس وقوائم منسّقة ومجموعات خوارزميات ومواد تعليمية، كتبها ويصونها مطوّرون جزائريون. نقطة انطلاق عملية إن كنت تتعلّم، وخريطة لا بأس بها لما يهتمّ به الناس هنا ويعلّمونه.",
    },
  },
];

export function findList(slug: string): CuratedList | undefined {
  return CURATED_LISTS.find((l) => l.slug === slug);
}

/** Fetch + merge every topic in a list, deduped by id and sorted by stars. */
async function loadListProjects(env: ServerEnv, list: CuratedList): Promise<PublicProject[]> {
  const pages = await Promise.all(
    list.topics.map((topic) =>
      apiGet<{ items: PublicProject[]; pagination: OffsetPagination }>(
        env,
        `/v1/projects?topic=${encodeURIComponent(topic)}&sort=stars&limit=50`,
      ),
    ),
  );
  const byId = new Map<number, PublicProject>();
  for (const page of pages) {
    for (const item of page.data?.items ?? []) byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => b.stars - a.stars);
}

/** Curated list hub — null when the slug is unknown (→ 404). */
export async function loadCuratedListHub(
  env: ServerEnv,
  locale: Locale,
  slug: string,
): Promise<HubView | null> {
  const list = findList(slug);
  if (!list) return null;
  const t = ui[locale];
  const copy = list[locale];
  const [projects, categoryNames] = await Promise.all([
    loadListProjects(env, list),
    categoryNameMap(env, locale),
  ]);
  // Deliberately NOT 404 on an empty result. The generated hubs 404 when empty
  // because an unknown language or topic really is a nonexistent page, but a
  // curated list is a real page whose slug we control: the intro is hand-written
  // content that stands on its own. 404-ing here would mean one API blip
  // de-indexes an editorial page. Unknown slugs still 404, above.
  const path = `/lists/${list.slug}`;
  const sep = locale === "ar" ? "، " : ", ";
  return {
    locale,
    title: `${copy.title}${sep}${t.siteName}`,
    description: copy.intro.slice(0, 155),
    heading: copy.title,
    intro: copy.intro,
    path,
    crumbs: [
      { name: t.breadcrumb.home, path: "/" },
      { name: t.lists.breadcrumb, path: "/lists" },
      { name: copy.title, path },
    ],
    projects,
    // Lists are curated and small: show the whole thing, no pager.
    pagination: {
      page: 1,
      limit: projects.length,
      total_count: projects.length,
      total_pages: 1,
    },
    categoryNames,
    showListCta: true,
  };
}
