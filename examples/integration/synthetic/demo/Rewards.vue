<template>
  <main>
    <h1>{{ rewards.title }}</h1>
    <p>{{ rewards.points }}</p>
  </main>
</template>
<script setup lang="ts">
import { ref } from "vue";
interface Rewards {
  title: string;
  points: number;
}
const rewards = ref<Rewards>({ title: "Rewards", points: 0 });
async function loadRewards() {
  const response = await fetch("/rewards");
  rewards.value = await response.json();
}
void loadRewards();
</script>
