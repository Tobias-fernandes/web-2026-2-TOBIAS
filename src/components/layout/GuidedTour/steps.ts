import { ROUTES } from "@/config/routes";
import type { TourStep } from "./types";

/**
 * The first-access tour, in the order of the menu.
 *
 * `target` is the `data-tour` value of the element to spotlight — the menu
 * links carry their route as `data-tour`. A step whose target is not on screen
 * (the menu is a closed sheet on a phone) opens centred instead of vanishing,
 * so the reader still gets the whole story.
 */
export const TOUR_STEPS: TourStep[] = [
  {
    id: "boas-vindas",
    title: "Boas-vindas ao AltoTech Manager",
    body: "Este guia rápido mostra onde fica cada parte do sistema. Use Avançar e Voltar para navegar, ou Parar para fechar quando quiser.",
  },
  {
    id: "painel",
    target: ROUTES.app.root,
    title: "Painel",
    body: "A visão geral da gestão: faturamento, horas lançadas, projetos e funil, além do andamento das metas e dos prazos mais próximos.",
  },
  {
    id: "metas",
    target: ROUTES.app.cycle,
    title: "Gestão e metas",
    body: "Defina as metas do ano — faturamento, projetos fechados, membros e satisfação dos clientes — e acompanhe quanto da gestão já passou.",
  },
  {
    id: "calendario",
    target: ROUTES.app.calendar,
    title: "Calendário",
    body: "Reuniões, processos seletivos e eventos da EJ, organizados por área.",
  },
  {
    id: "projetos",
    target: ROUTES.app.projects,
    title: "Projetos, alocação e horas",
    body: "O quadro de projetos, do planejamento à entrega. Em Alocação você distribui as pessoas entre os projetos, e em Minhas horas cada membro lança o que trabalhou.",
  },
  {
    id: "comercial",
    target: ROUTES.app.funnel,
    title: "Funil e clientes",
    body: "As negociações em andamento, etapa por etapa. Os contatos ficam em Clientes, com o histórico preservado de uma gestão para a outra.",
  },
  {
    id: "financeiro",
    target: ROUTES.app.finance,
    permission: "finance:view",
    title: "Contas e fluxo de caixa",
    body: "Contas a pagar e a receber, com o saldo do caixa. Aparece só para quem tem acesso ao financeiro.",
  },
  {
    id: "membros",
    target: ROUTES.app.members,
    title: "Membros",
    body: "Admita as pessoas da EJ pelo e-mail: elas recebem um convite para entrar e também podem usar o login com Google com o mesmo e-mail.",
  },
  {
    id: "perfil",
    target: ROUTES.app.profile,
    title: "Meu perfil",
    body: "Seus dados de contato e sua foto, que aparece para o resto da equipe.",
  },
  {
    id: "assistente",
    target: "chat",
    needsChat: true,
    title: "Assistente de IA",
    body: "Tire dúvidas sobre o sistema e pergunte a hora certa do Brasil. Ele lembra das conversas anteriores, mesmo depois de você sair e voltar.",
  },
  {
    id: "fim",
    target: "guia",
    title: "Tudo pronto!",
    body: "Você pode rever este guia quando quiser pelo botão Guia do sistema, aqui no menu. A página Como funciona traz o passo a passo completo.",
  },
];
