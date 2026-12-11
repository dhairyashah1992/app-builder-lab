import { defineConfig } from "@adobe/aio-commerce-lib-app/config";

export default defineConfig({
  metadata: {
    id: "customer-welcome-notifier",
    displayName: "Customer Welcome Notifier",
    description: "Notifies a simulated external welcome service when a new customer account is created via headless storefront registration.",
    version: "1.1.0",
  },
  eventing: {
    commerce: [{
      provider: {
        label: "Customer Welcome Events",
        description: "Customer account save notifications for the welcome service.",
      },
      events: [{
        name: "observer.customer_save_commit_after",
        label: "Customer Saved",
        description: "Detects newly saved customer accounts for welcome notifications.",
        fields: [{ name: "email" }, { name: "created_at" }, { name: "updated_at" }],
        runtimeActions: ["welcome-notifications/handle-customer-created"],
      }],
    }],
  },
  businessConfig: {
    schema: [{
      name: "welcome_service_base_url",
      type: "url",
      label: "Welcome Service Capture URL",
      default: "https://aisenseapi.com/services/v1/webhook_capture",
    }],
  },
});
