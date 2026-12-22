import { Component, type ErrorInfo, type ReactNode } from "react";
import { CopyButton } from "./CopyButton";
import styles from "./ErrorBoundary.module.css";
import { IconBrandMark } from "./icons";

type Props = {
  children: ReactNode;
};

type State = {
  error: Error | null;
};

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", error, info.componentStack);
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }
    const detailsText = this.state.error.stack || this.state.error.message;

    return (
      <div role="alert" className={styles.backdrop}>
        <div className={styles.card}>
          <IconBrandMark size={28} className={styles.mark} />
          <h1 className={styles.title}>Что-то пошло не так</h1>
          <p className={styles.description}>
            Интерфейс столкнулся с неожиданной ошибкой. Ваши чаты на сервере в безопасности.
          </p>
          <details className={styles.details}>
            <summary className={styles.summary}>Технические детали</summary>
            <div className={styles.preWrap}>
              <div className={styles.preHead}>
                <span>Стек ошибки</span>
                <CopyButton text={detailsText} label="Копировать" copiedLabel="Скопировано" />
              </div>
              <pre className={styles.pre}>{detailsText}</pre>
            </div>
          </details>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.retryBtn}
              onClick={() => this.setState({ error: null })}
            >
              Попробовать снова
            </button>
            <button
              type="button"
              className={styles.reloadBtn}
              onClick={() => window.location.reload()}
            >
              Перезагрузить страницу
            </button>
          </div>
        </div>
      </div>
    );
  }
}
