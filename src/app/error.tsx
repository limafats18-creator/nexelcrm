'use client';

/**
 * Limite de erro do app.
 *
 * Sem isto, o Next.js entrega a página genérica de "Application error" —
 * que não diz nada. Para quem opera o sistema, um erro sem causa é um
 * erro sem diagnóstico: o digest é o único dado útil, e ele só aparece
 * nos registros do servidor.
 *
 * Aqui a mensagem aparece. Em desenvolvimento, a mensagem real. Em
 * produção, o Next.js substitui a mensagem do erro de servidor por um
 * texto genérico — mas o digest continua, e é ele que amarra a tela ao
 * registro do servidor.
 *
 * A causa mais comum de erro em produção é configuração ausente
 * (variável de ambiente não definida). O build agora exige as variáveis
 * antes de compilar, então esse caso não chega aqui; o que chega é
 * falha de verdade — e merece mensagem.
 */

import { useEffect } from 'react';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // O registro do servidor é a fonte; o console do browser é o espelho.
    console.error(error);
  }, [error]);

  return (
    <main className="grid min-h-dvh place-items-center bg-bg px-6 py-12">
      <div className="w-full max-w-lg">
        <div className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-md bg-brand text-sm font-bold text-brand-ink">
            N
          </span>
          <span className="font-display text-lg font-semibold tracking-tight">NEXEL</span>
        </div>

        <h1 className="mt-10 font-display text-2xl font-semibold tracking-tight">
          Algo quebrou nesta tela.
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-text-muted">
          O erro foi registrado no servidor. A causa costuma ser configuração ausente — variáveis
          de ambiente não definidas, ou um serviço que não respondeu.
        </p>

        {error.message ? (
          <p className="mt-6 rounded-lg border border-border bg-surface px-4 py-3 font-mono text-xs leading-relaxed text-text-muted">
            {error.message}
          </p>
        ) : null}

        {error.digest ? (
          <p className="mt-3 text-xs text-text-subtle">
            Código para o registro do servidor: <span className="font-mono">{error.digest}</span>
          </p>
        ) : null}

        <div className="mt-8">
          <button
            type="button"
            onClick={reset}
            className="rounded-md bg-brand px-4 py-2 text-sm font-semibold text-brand-ink transition hover:bg-brand-muted"
          >
            Tentar de novo
          </button>
        </div>
      </div>
    </main>
  );
}
